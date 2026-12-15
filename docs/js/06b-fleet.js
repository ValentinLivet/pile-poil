// Type de chaque bus (Hydrogène, Articulé, Standard récent / ancien, Jaune), repéré à son numéro.
// L'API Optymo ne donne pas le modèle : la liste vient de docs/data/fleet.json (commune à tous) et de ce que
// tu choisis dans la fiche d'un bus (gardé sur ton téléphone). Ton choix est aussi envoyé, sans aucun nom ni
// identifiant, pour compléter la liste commune.

const FLEET_TYPES = {
  hydrogene: "Hydrogène", double: "Articulé", simple_recent: "Standard récent", simple_ancien: "Standard ancien",
  simple: "Standard", jaune: "Jaune",
};
// « Standard » seul = génération pas encore précisée : affiché s'il est déjà enregistré, mais plus proposé au choix
const FLEET_TYPES_PICK = Object.keys(FLEET_TYPES).filter((id) => id !== "simple");
let fleetShared = {}; // numéro -> type, liste commune (fleet.json)

function loadFleetMine() {
  try { return JSON.parse(localStorage.getItem("busTypes") || "{}") || {}; } catch { return {}; }
}

async function loadFleet() {
  try {
    const data = await (await fetch("data/fleet.json")).json();
    fleetShared = data.buses || {};
  } catch { /* hors ligne : on garde ce qu'on a */ }
}

// Type d'un bus : ton choix d'abord, puis la liste commune ; null si inconnu
function busType(number) {
  const key = String(number || "");
  const mine = loadFleetMine()[key];
  const type = mine || fleetShared[key];
  return FLEET_TYPES[type] ? type : null;
}

// HTML de la ligne « Type » de la fiche d'un bus
function busTypeHtml(number) {
  const key = String(number || "");
  if (!/^\d{1,4}$/.test(key)) return "";
  const type = busType(key);
  const buttons = FLEET_TYPES_PICK.map((id) =>
    `<button type="button" class="bus-type-btn${id === type ? " on" : ""}" data-bus="${key}" data-type="${id}">${FLEET_TYPES[id]}</button>`).join("");
  return type
    ? `<div class="bus-type"><span class="bus-type-label">Type : <b>${FLEET_TYPES[type]}</b></span>
        <details class="bus-type-edit"><summary>Corriger</summary><div class="bus-type-btns">${buttons}</div></details></div>`
    : `<div class="bus-type unknown"><span class="bus-type-label">Type :</span>
        <details class="bus-type-edit"><summary>définir</summary><div class="bus-type-btns">${buttons}</div></details></div>`;
}

// ---------- Liste des bus (Réglages › Les bus) ----------
// Numéros de bus croisés sur la carte, gardés sur ce téléphone : la liste grandit avec l'usage
function loadSeen() {
  try { return JSON.parse(localStorage.getItem("busSeen") || "[]") || []; } catch { return []; }
}

function noteSeenBuses(vehicles) {
  const seen = new Set(loadSeen());
  const before = seen.size;
  for (const v of vehicles || []) if (/^\d{1,4}$/.test(String(v.vehicle || ""))) seen.add(String(v.vehicle));
  if (seen.size !== before) localStorage.setItem("busSeen", JSON.stringify([...seen]));
}

// Tous les bus connus : liste commune, choix de ce téléphone, bus déjà croisés
function knownBuses() {
  const all = new Set([...Object.keys(fleetShared), ...Object.keys(loadFleetMine()), ...loadSeen()]);
  return [...all].filter((n) => /^\d{1,4}$/.test(n)).sort((a, b) => Number(a) - Number(b));
}

function renderFleet() {
  const buses = knownBuses();
  const typed = buses.filter((n) => busType(n));
  const missing = buses.length - typed.length;
  const counts = {};
  for (const n of typed) counts[busType(n)] = (counts[busType(n)] || 0) + 1;
  const chips = Object.keys(FLEET_TYPES).filter((id) => counts[id])
    .map((id) => `<span class="fleet-chip">${FLEET_TYPES[id]} <b>${counts[id]}</b></span>`).join("");
  $("fleet-summary").innerHTML = buses.length
    ? `<p class="fleet-total"><b>${buses.length}</b> bus connus · <b>${typed.length}</b> renseignés${missing ? ` · <b>${missing}</b> à définir` : " · rien ne manque"}</p>
       <div class="fleet-chips">${chips || "<span class='muted'>Aucun type renseigné pour l'instant</span>"}</div>`
    : "<p class='muted'>Aucun bus connu pour l'instant : ouvre la carte, la liste se remplira.</p>";
  const onlyMissing = $("fleet-only-missing").checked;
  const shown = onlyMissing ? buses.filter((n) => !busType(n)) : buses;
  $("fleet-list").innerHTML = shown.length
    ? shown.map((n) => `<div class="fleet-row"><span class="fleet-num">N° ${n}</span>${busTypeHtml(n)}</div>`).join("")
    : "<p class='muted'>Rien à afficher.</p>";
}

// Clic sur un type dans une fiche : on le garde, on l'envoie, on rafraîchit la fiche
function setupFleet() {
  $("btn-fleet").addEventListener("click", () => showView("fleet"));
  $("btn-fleet-back").addEventListener("click", () => showView("settings"));
  $("fleet-only-missing").addEventListener("change", renderFleet);
  document.addEventListener("click", (event) => {
    const button = event.target.closest(".bus-type-btn");
    if (!button) return;
    const number = button.dataset.bus, type = button.dataset.type;
    if (!/^\d{1,4}$/.test(number) || !FLEET_TYPES[type]) return;
    const mine = loadFleetMine();
    mine[number] = type;
    localStorage.setItem("busTypes", JSON.stringify(mine));
    fetch(`${ALERTS_API}/fleet`, { // anonyme : seulement numéro + type
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ num: number, type }),
    }).catch(() => {});
    const box = button.closest(".bus-type");
    if (box) box.outerHTML = busTypeHtml(number);
    if (state.view === "fleet") renderFleet(); // la liste et les totaux se mettent à jour
  });
}
