// Pile Poil — Sauvegarder / restaurer mes réglages dans un fichier (changer de téléphone sans compte ni serveur).
// Le fichier contient les trajets, lieux, favoris, emploi du temps, vacances et préférences. Pas l'abonnement
// aux alertes : il est propre à chaque téléphone (il faut réactiver les alertes après une restauration).

"use strict";

const BACKUP_KEYS = ["trips", "activeTrip", "places", "favorites", "schedule", "schedulePauses", "scheduleEarly",
  "icsSources", "tripSettings", "alertSettings", "theme", "busMotion", "planMode", "sharingLayers", "marginFolded"];

function backupData() {
  const data = {};
  for (const key of BACKUP_KEYS) {
    const value = readStorage(key, null);
    if (value !== null) data[key] = value;
  }
  return { app: "pile-poil", version: 1, saved: new Date().toISOString(), data };
}

async function saveBackup() {
  const text = JSON.stringify(backupData(), null, 1);
  const name = `pile-poil-reglages-${dateKey(new Date())}.json`;
  const file = new File([text], name, { type: "application/json" });
  // Sur téléphone : feuille de partage (Drive, e-mail, WhatsApp…) ; sinon téléchargement classique
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Réglages Pile Poil" });
      return;
    } catch (err) {
      if (err.name === "AbortError") return; // partage annulé
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function restoreBackup(file) {
  const status = $("backup-status");
  status.textContent = "";
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { status.textContent = "Fichier trop gros : ce n'est pas une sauvegarde Pile Poil."; return; }
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { backup = null; }
  if (!backup || backup.app !== "pile-poil" || typeof backup.data !== "object" || !backup.data) {
    status.textContent = "Ce fichier n'est pas une sauvegarde Pile Poil.";
    return;
  }
  const when = new Date(backup.saved).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  if (!confirm(`Remplacer tes trajets, lieux, favoris et emploi du temps par ceux de la sauvegarde du ${when} ?`)) return;
  // Les alertes : le réglage revient, mais désactivé (l'abonnement est propre à chaque téléphone)
  const wasOn = backup.data.alertSettings && backup.data.alertSettings.on;
  if (wasOn) backup.data.alertSettings = { ...backup.data.alertSettings, on: false };
  if (alerts.settings.on) await disableAlerts().catch(() => {});
  for (const key of BACKUP_KEYS) {
    if (key in backup.data) writeStorage(key, backup.data[key]);
    else localStorage.removeItem(key);
  }
  writeStorage("onboarded", true);
  if (wasOn) writeStorage("restoreAlertHint", true);
  location.reload(); // tout relire proprement (les fichiers js lisent leurs réglages au chargement)
}

function setupBackup() {
  $("btn-backup-save").addEventListener("click", saveBackup);
  $("btn-backup-restore").addEventListener("click", () => $("backup-file").click());
  $("backup-file").addEventListener("change", (event) => {
    restoreBackup(event.target.files[0]);
    event.target.value = "";
  });
  // Après une restauration où les alertes étaient actives : on rappelle de les réactiver
  if (readStorage("restoreAlertHint", false)) {
    localStorage.removeItem("restoreAlertHint");
    setTimeout(() => {
      showView("schedule");
      $("alerts-status").textContent = "Réglages restaurés : réactive les alertes sur ce téléphone.";
      $("set-alerts").scrollIntoView({ block: "center" });
    }, 800);
  }
}
