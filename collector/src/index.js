// Collecteur Pile Poil : relève la position de tous les bus Optymo toutes les 15 s, 24 h/24,
// et la garde dans une petite base SQLite (Durable Object Cloudflare, offre gratuite).
// But : mesurer sur plusieurs semaines les retards habituels par ligne, heure et type de jour.
//
// Fonctionnement :
//  - un Durable Object "Collector" (une seule instance) se réveille toutes les 15 s grâce à une alarme ;
//  - à chaque réveil il lit les 2 flux Optymo et n'enregistre QUE les bus dont la position a changé
//    (un bus n'envoie sa position que toutes les 20-40 s) : 1 ligne de base par relevé ;
//  - une tâche cron (toutes les minutes) relance l'alarme si elle s'était arrêtée ;
//  - adresses : /status (public : état de la collecte), /export?from=…&to=… (protégé par un jeton).
//
// Limites gratuites (vérifiées le 2026-12-12) : 100 000 requêtes/jour, 100 000 lignes écrites/jour,
// 5 Go stockés. Ici : ~5 800 alarmes + 1 440 crons/jour, ~11 500 lignes écrites/jour, ~5-10 Mo/jour.

import { DurableObject } from "cloudflare:workers";

const FEEDS = [
  { name: "urb", url: "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_urb.php" },
  { name: "sub", url: "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_sub.php" },
];
const INTERVAL = 15000;                       // ms entre deux relevés
const NIGHT_INTERVAL = 5 * 60000;             // la nuit (1 h - 4 h 30), presque aucun bus : toutes les 5 min
const KEEP_DAYS = 180;                        // on efface les relevés de plus de 6 mois
const USER_AGENT = "PilePoil-collecteur (appli perso, 1 requete / 15 s)";

// Heure de Paris (le serveur Cloudflare est en UTC)
function parisHour(date) {
  const text = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "numeric", minute: "numeric" }).format(date);
  const [h, m] = text.split(":").map(Number);
  return h + m / 60;
}

export class Collector extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // t = heure du relevé (ms) ; data = bus qui ont bougé, en JSON compact
    this.sql.exec(`CREATE TABLE IF NOT EXISTS snapshots (t INTEGER PRIMARY KEY, data TEXT NOT NULL)`);
    // Petites infos d'état : dernier relevé réussi, dernière erreur, positions précédentes
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`);
  }

  getMeta(key, fallback = null) {
    const row = this.sql.exec(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0];
    return row ? JSON.parse(row.value) : fallback;
  }

  setMeta(key, value) {
    this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`, key, JSON.stringify(value));
  }

  // Appelée par le cron : relance l'alarme si elle n'existe plus (ex. après un déploiement)
  async ensureRunning() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async alarm() {
    const now = Date.now();
    const hour = parisHour(new Date(now));
    const night = hour >= 1 && hour < 4.5;
    // On reprogramme d'abord : même si ce relevé échoue, le suivant aura lieu
    await this.ctx.storage.setAlarm(now + (night ? NIGHT_INTERVAL : INTERVAL));
    try {
      await this.collect(now);
    } catch (err) {
      this.setMeta("lastError", { t: now, message: String(err && err.message || err) });
    }
  }

  async collect(now) {
    const previous = this.getMeta("positions", {}); // id -> "lat,lon,horodate" du dernier relevé
    const current = {};
    const changed = [];
    const results = await Promise.allSettled(FEEDS.map(async (feed) => {
      const response = await fetch(feed.url, {
        headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`${feed.name} : HTTP ${response.status}`);
      return { feed, data: await response.json() };
    }));
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    if (!ok.length) throw new Error(results.map((r) => r.reason && r.reason.message).join(" ; "));

    for (const { feed, data } of ok) {
      for (const raw of Object.values(data || {})) {
        const lat = parseFloat(raw.lat), lon = parseFloat(raw.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const id = `${feed.name}-${raw.pupitre}`;
        const key = `${lat.toFixed(5)},${lon.toFixed(5)},${raw.horodate || ""}`;
        current[id] = key;
        if (previous[id] === key) continue; // n'a pas bougé depuis le dernier relevé
        // Format compact : [id, ligne, destination ou trajet, lat, lon, horodate, icone]
        changed.push([id, raw.ligne, raw.trajet || raw.course || "", +lat.toFixed(5), +lon.toFixed(5),
          raw.horodate || "", raw.icone || ""]);
      }
    }
    if (changed.length) this.sql.exec(`INSERT OR REPLACE INTO snapshots (t, data) VALUES (?, ?)`, now, JSON.stringify(changed));
    this.setMeta("positions", current);
    this.setMeta("last", { t: now, buses: Object.keys(current).length, changed: changed.length, feeds: ok.length });

    // Ménage une fois par jour : relevés trop anciens
    const lastCleanup = this.getMeta("lastCleanup", 0);
    if (now - lastCleanup > 86400000) {
      this.sql.exec(`DELETE FROM snapshots WHERE t < ?`, now - KEEP_DAYS * 86400000);
      this.setMeta("lastCleanup", now);
    }
  }

  status() {
    const stats = this.sql.exec(`SELECT COUNT(*) AS n, MIN(t) AS first, MAX(t) AS lastT FROM snapshots`).toArray()[0];
    return {
      relevesEnregistres: stats.n,
      premier: stats.first ? new Date(stats.first).toISOString() : null,
      dernier: this.getMeta("last"),
      derniereErreur: this.getMeta("lastError"),
      tailleBaseMo: Math.round(this.ctx.storage.sql.databaseSize / 1e5) / 10,
    };
  }

  // Relevés entre deux dates (ms), au plus 2 000 lignes par appel (pagination avec "from")
  exportRange(from, to) {
    return this.sql.exec(`SELECT t, data FROM snapshots WHERE t >= ? AND t < ? ORDER BY t LIMIT 2000`, from, to)
      .toArray().map((r) => ({ t: r.t, data: JSON.parse(r.data) }));
  }
}

function collector(env) {
  return env.COLLECTOR.get(env.COLLECTOR.idFromName("main"));
}

// Compare le jeton reçu au secret en temps constant (on compare leurs empreintes, de même longueur),
// pour qu'un attaquant ne puisse pas le deviner caractère par caractère en mesurant le temps de réponse
async function sameSecret(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(a, b);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const stub = collector(env);
    if (url.pathname === "/status") {
      await stub.ensureRunning();
      return json(await stub.status());
    }
    if (url.pathname === "/export") {
      // Jeton secret (npx wrangler secret put EXPORT_TOKEN) : jamais écrit dans le code ni dans Git
      if (!env.EXPORT_TOKEN || !await sameSecret(request.headers.get("authorization") || "", `Bearer ${env.EXPORT_TOKEN}`)) {
        return json({ error: "non autorisé" }, 401);
      }
      const from = Number(url.searchParams.get("from")) || 0;
      const to = Number(url.searchParams.get("to")) || Date.now();
      return json(await stub.exportRange(from, to));
    }
    return json({ service: "Collecteur Pile Poil", voir: "/status" });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(collector(env).ensureRunning());
  },
};
