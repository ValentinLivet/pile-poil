// Pile Poil — État de l'appli, carte (Leaflet + fond MapLibre) et petits utilitaires.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// Version de l'appli (MAJEUR.MINEUR.CORRECTIF, voir CHANGELOG.md). Le « build » est le numéro ?v= des scripts dans index.html :
// il monte à chaque mise en ligne et sert à forcer le rechargement des fichiers.
const APP_VERSION = "0.13.0";
const appBuild = () => (document.querySelector('script[src*="10-main.js"]')?.getAttribute("src") || "").split("v=")[1] || "?";
const appVersionText = () => `${APP_VERSION} (build ${appBuild()})`;

const BELFORT = [47.6387, 6.8629];
const DEPARTURES_PAGE = 15; // nombre de passages affichés avant "Voir plus"

// État global de l'appli
const state = {
  routes: [],             // lignes (data/routes.json)
  routesById: {},
  stops: [],              // arrêts (data/stops.json)
  calendar: {},           // services (data/calendar.json)
  visibleRoutes: new Set(),
  category: "urbain",
  sort: "number",
  routeLayers: {},        // id ligne -> calque Leaflet du tracé
  stopLayer: null,
  currentStop: null,      // arrêt affiché dans la fiche
  currentDepartures: [],  // passages calculés pour cet arrêt
  lineFilter: null,       // filtre de ligne dans la fiche arrêt
  shownCount: DEPARTURES_PAGE,
  view: "map",            // onglet affiché : "map", "trip", "stops" ou "favs"
};

// ---------- Carte ----------

// Pas de boutons +/- (sur téléphone on zoome avec deux doigts) ni de crédits Leaflet :
// les crédits sont dans notre bouton ⓘ (#credits)
const map = L.map("map", { zoomControl: false, attributionControl: false, maxZoom: 19 }).setView(BELFORT, 13);

// Fond de carte vectoriel OpenFreeMap (gratuit, sans clé), avec nos couleurs :
// data/map-light.json et data/map-dark.json, générés par scripts/build_map_style.py
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme === "dark" ? "dark" : "light";
const mapStyleUrl = () => new URL(`data/map-${currentTheme()}.json`, location.href).href;
let baseMap = null;
if (window.maplibregl && L.maplibreGL) {
  baseMap = L.maplibreGL({ style: mapStyleUrl() }).addTo(map);
  // Quelques types de lieux n'ont pas d'icône dans le jeu d'icônes d'OpenFreeMap : image vide
  // (sinon MapLibre écrit un avertissement par icône manquante dans la console)
  const gl = baseMap.getMaplibreMap();
  if (gl) gl.on("styleimagemissing", (e) => {
    if (!gl.hasImage(e.id)) gl.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
  });
} else {
  // Secours si MapLibre n'a pas pu se charger : l'ancien fond OpenStreetMap en images
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(map);
}

// Crédits : visibles au démarrage, repliés dès qu'on touche la carte ou après 5 s
// (comme l'autorisent les règles d'OpenStreetMap), le bouton ⓘ les rouvre.
function setupCredits() {
  const credits = $("credits");
  const collapse = () => credits.classList.remove("open");
  setTimeout(collapse, 5000);
  map.once("movestart click", collapse);
  $("btn-credits").addEventListener("click", (e) => {
    e.stopPropagation();
    credits.classList.toggle("open");
  });
}

// Le rendu "canvas" dessine les centaines d'arrêts beaucoup plus vite que des éléments HTML,
// et "tolerance" agrandit la zone cliquable (pratique au doigt).
const canvas = L.canvas({ tolerance: 8 });

// ---------- Utilitaires ----------

// Protège un texte venu de l'extérieur (API Optymo, vélos, info trafic) avant de l'insérer dans
// du HTML : sans ça, un texte piégé contenant des balises pourrait exécuter du code dans l'appli.
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}


const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $("status").textContent = (state.gtfsExpired ? "⚠ Horaires périmés · " : "") + text;
}

// Catégorie d'une ligne pour les onglets
function routeCategory(route) {
  if (/ - Ligne [A-Z]$/.test(route.long)) return "scolaire";
  // La ligne 9 est déclarée "suburbain" dans le GTFS mais c'est une ligne de Belfort
  if (route.agency === "OPTYMO_URB" || Number(route.short) <= 9) return "urbain";
  return "suburbain";
}

// Élément cliquable qui n'est pas un <button> (ligne de liste, carte) : annoncé comme un bouton par les lecteurs
// d'écran (TalkBack, VoiceOver) et utilisable au clavier (Entrée ou Espace)
function makeClickable(el, onClick) {
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.addEventListener("click", onClick);
  el.addEventListener("keydown", (e) => {
    if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(e); }
  });
}

// Bouton à deux états (onglet, jour, couleur…) : style « on » + état lu par les lecteurs d'écran
function setOn(button, on) {
  button.classList.toggle("on", on);
  button.setAttribute("aria-pressed", on ? "true" : "false");
}

// Couleur CSS sûre (« #RGB » ou « #RRGGBB ») : protège le style en ligne contre des données inattendues
function safeColor(value, fallback) {
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(value)) ? value : fallback;
}

function badgeHtml(route) {
  if (!route) return "";
  return `<span class="badge" style="background:${safeColor(route.color, "#666")};color:${safeColor(route.text, "#fff")}">${escapeHtml(route.short)}</span>`;
}

// Enlève accents et majuscules pour la recherche ("Sévenans" == "sevenans")
function normalize(text) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function formatTime(date) {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

// Date au format GTFS "AAAAMMJJ"
function gtfsDate(date) {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}${m}${d}`;
}

// Un service circule-t-il ce jour-là ? (règles GTFS calendar + calendar_dates)
// Origine des heures GTFS d'un jour de service : « midi moins 12 h », et non minuit. Les deux sont identiques
// sauf les jours de changement d'heure (fin mars, fin octobre), où partir de minuit décalerait d'une heure
// tous les passages après 3 h du matin. day : n'importe quel moment de ce jour (heure locale).
function serviceBase(day) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12).getTime() - 12 * 3600000;
}

function serviceRunsOn(serviceId, date) {
  const service = state.calendar[serviceId];
  if (!service) return false;
  const day = gtfsDate(date);
  if (service.remove.includes(day)) return false;
  if (service.add.includes(day)) return true;
  const weekday = (date.getDay() + 6) % 7; // JS : 0 = dimanche ; GTFS : 0 = lundi
  return service.days[weekday] === 1 && day >= service.start && day <= service.end;
}
