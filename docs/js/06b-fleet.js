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

// Clic sur un type dans une fiche : on le garde, on l'envoie, on rafraîchit la fiche
function setupFleet() {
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
  });
}
