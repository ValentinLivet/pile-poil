// Pile Poil — serveur d'alertes « pars maintenant » (Cloudflare Worker, gratuit).
//
// Pourquoi un serveur : une page web fermée ne peut rien déclencher. L'appli envoie ici, à l'avance,
// les heures de ses alertes (calculées avec l'emploi du temps). Chaque minute, une tâche planifiée (cron)
// regarde s'il y a une alerte à l'heure et « réveille » le téléphone via le service de push du navigateur
// (Web Push). Le téléphone vient alors chercher le texte de l'alerte (/pending) et l'affiche.
//
// On n'envoie AUCUNE donnée dans le push lui-même : pas besoin de chiffrer le message, et le service
// de push (Google, Mozilla…) ne voit rien. Seule la signature VAPID prouve que le push vient de nous.
//
// Ce qui est stocké (base D1) : un identifiant aléatoire, l'empreinte d'un jeton, l'adresse de push
// du téléphone, et les alertes (heure, titre, texte). Aucun nom, aucune position.
//
// Variables : VAPID_PUBLIC (clé publique, pas secrète), VAPID_SUBJECT, ALLOWED_ORIGINS (wrangler.toml)
// Secrets    : VAPID_PRIVATE (wrangler secret put VAPID_PRIVATE) — jamais dans Git ;
//              OWNER_CODE (code tapé une fois dans l'appli pour recevoir une notification à chaque retour) ;
//              FEEDBACK_TOKEN (jeton de la tâche cloud qui lit les retours et prépare les corrections).

const MAX_ALERTS = 60;              // par téléphone
const TRANSFER_NOTICE = 4 * 60000;  // alerte de correspondance : 4 min avant l'arrivée à l'arrêt de changement
const HORIZON = 8 * 86400000;       // alertes acceptées jusqu'à 8 jours à l'avance
const LATE = 15 * 60000;            // une alerte en retard de plus de 15 min n'est plus envoyée
const TEXT_MAX = 160;
const BODY_MAX = 256 * 1024;        // taille maximale d'une requête (60 alertes avec leurs parcours ≈ 100 Ko)
// Limites anti-abus par adresse IP et par heure (l'IP n'est gardée que sous forme d'empreinte salée)
const RATE = { sync: 300, ics: 120, feedback: 10, test: 20, fleet: 60, owner: 10, admin: 60 }; // larges : plusieurs amis peuvent partager une IP (wifi de l'école)
const FEEDBACK_MAX_UNREAD = 500;    // au-delà, on refuse les nouveaux messages (protège la base)

// Services de push connus : on refuse toute autre adresse (sinon le serveur pourrait servir
// à envoyer des requêtes n'importe où)
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^push\.services\.mozilla\.com$/];

// ---------- Outils ----------

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text) {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function sha256(text) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim());
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0] || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

const ID_RE = /^[a-f0-9]{32}$/;

function clean(text) {
  return String(text || "").replace(/[\u0000-\u001f]/g, " ").slice(0, TEXT_MAX);
}

// Vérifie l'identifiant et le jeton ; renvoie l'abonnement existant (ou null s'il n'existe pas)
async function authenticate(env, body) {
  if (!ID_RE.test(body.id || "") || !ID_RE.test(body.token || "")) throw new Error("bad-id");
  const sub = await env.DB.prepare("SELECT id, token_hash, endpoint FROM subs WHERE id = ?").bind(body.id).first();
  if (sub && sub.token_hash !== await sha256(body.token)) throw new Error("forbidden");
  return sub;
}

// Lit le corps JSON en s'arrêtant à BODY_MAX octets (un envoi « en morceaux » n'a pas de Content-Length)
async function readJson(request) {
  if (Number(request.headers.get("Content-Length") || 0) > BODY_MAX) throw new Error("too-big");
  if (!request.body) throw new Error("bad-json");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > BODY_MAX) { await reader.cancel(); throw new Error("too-big"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
  let body;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error("bad-json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("bad-json");
  return body;
}

// Limite anti-abus : au plus « max » requêtes de ce type par heure et par adresse IP.
// On ne garde qu'une empreinte salée de l'IP (le sel est la clé privée VAPID, secrète), effacée après 1 h.
async function rateLimited(request, env, kind) {
  const ip = await sha256(`${request.headers.get("CF-Connecting-IP") || "?"}|${kind}|${env.VAPID_PRIVATE}`);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM hits WHERE ip_hash = ? AND at > ?").bind(ip, now - 3600000).first();
  if (row.n >= RATE[kind]) return true;
  await env.DB.prepare("INSERT INTO hits (ip_hash, at) VALUES (?, ?)").bind(ip, now).run();
  return false;
}

// ---------- Web Push (sans contenu) ----------

let signingKey = null;

async function vapidKey(env) {
  if (signingKey) return signingKey;
  const pub = fromB64url(env.VAPID_PUBLIC); // 65 octets : 0x04 + x (32) + y (32)
  signingKey = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256", x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), d: env.VAPID_PRIVATE, ext: true,
  }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return signingKey;
}

// Jeton VAPID (JWT signé ES256) : prouve au service de push que l'envoi vient bien de ce serveur
async function vapidHeader(env, endpoint) {
  const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT,
  })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await vapidKey(env), new TextEncoder().encode(unsigned));
  return `vapid t=${unsigned}.${b64url(signature)}, k=${env.VAPID_PUBLIC}`;
}

async function sendPush(env, endpoint) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: await vapidHeader(env, endpoint), TTL: "900", Urgency: "high", "Content-Length": "0" },
  });
  return response.status;
}

// ---------- Retard en direct (API temps réel Optymo) ----------
// Avec chaque alerte « pars avant », l'appli envoie le parcours théorique du bus conseillé jusqu'à l'arrêt
// où on monte : [lat, lon, heure prévue] pour chaque arrêt. À l'heure de l'alerte, on regarde où sont
// les bus de la ligne : un bus posé sur ce parcours donne le retard (même calcul que js/08-predictions.js).
// En retard → l'alerte est repoussée d'autant (puis revérifiée) ; le texte indique le retard réel.
const FEEDS = [
  "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_urb.php",
  "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_sub.php",
];
const LAT_M = 111320;
const LON_M = 111320 * Math.cos((47.64 * Math.PI) / 180);
const MATCH_MAX_DISTANCE = 400; // m
const MAX_EARLY = -5 * 60;      // s
const MAX_LATE = 20 * 60;       // s (au-delà, c'est sûrement le bus suivant)
const POSTPONE_MAX = 25 * 60000; // une alerte n'est jamais repoussée de plus de 25 min
const PARIS = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });

function hm(ms) { return PARIS.format(new Date(ms)); }

function normalize(text) {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

// Décalage de l'heure de Paris par rapport à l'heure universelle (ms), pour lire « 14/12/2026 09:31 »
function parisOffset(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+parts.year, parts.month - 1, +parts.day, +parts.hour, +parts.minute) - Math.floor(ms / 60000) * 60000;
}

async function fetchVehicles() {
  const results = await Promise.allSettled(FEEDS.map(async (url) => {
    const response = await fetch(url, { headers: { "User-Agent": "PilePoil-alertes (verification avant alerte)" },
      signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }));
  const now = Date.now();
  const offset = parisOffset(now);
  const vehicles = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const raw of Object.values(r.value || {})) {
      const lat = parseFloat(raw.lat), lon = parseFloat(raw.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      let time = null;
      const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/.exec(raw.horodate || "");
      if (m) time = Date.UTC(+m[3], m[2] - 1, +m[1], +m[4], +m[5]) - offset;
      vehicles.push({ route: String(raw.ligne), lat, lon, time, waiting: raw.icone === "T",
        destination: raw.trajet ? String(raw.trajet).split("/").pop() : raw.course });
    }
  }
  return vehicles;
}

// Retard (s) du bus conseillé, ou null s'il n'est pas (encore) visible sur son parcours
function trackDelay(check, vehicles, now) {
  const dest = (check.dest || []).map(normalize).filter(Boolean);
  let best = null;
  for (const v of vehicles) {
    if (v.route !== String(check.route)) continue;
    const d = normalize(v.destination);
    if (d && dest.length && !dest.some((x) => d.includes(x) || x.includes(d))) continue;
    // Moment réel du relevé (les positions ont ~25 s de retard ; l'horodatage est à la minute)
    const seen = (v.time && now - v.time > 2 * 60000 ? v.time + 30000 : now - 25000) / 1000;
    const px = v.lon * LON_M, py = v.lat * LAT_M;
    const pts = check.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][1] * LON_M, ay = pts[i][0] * LAT_M;
      const dx = pts[i + 1][1] * LON_M - ax, dy = pts[i + 1][0] * LAT_M - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (dist > MATCH_MAX_DISTANCE) continue;
      const scheduled = pts[i][2] + t * (pts[i + 1][2] - pts[i][2]);
      let delay = seen - scheduled;
      const atStart = check.first && i === 0 && t < 0.15;
      if (v.waiting) {
        if (!atStart || delay < -30 * 60 || delay > 3 * 60) continue;
      } else if (delay < MAX_EARLY || delay > MAX_LATE) continue;
      if (atStart && delay < 0) delay = 0; // en attente au terminus avant l'heure : partira à l'heure
      const score = Math.abs(delay) + dist / 5;
      if (!best || score < best.score) best = { delay, score };
    }
  }
  return best ? best.delay : null;
}

function delayWords(seconds) {
  const min = Math.round(seconds / 60);
  if (min === 0) return "à l'heure";
  return min > 0 ? `en retard de ${min} min` : `en avance de ${-min} min`;
}

// Texte de l'alerte avec le retard réel. level : 1 = pars (tranquillement), 2 = presse-toi (d'un bon pas), 3 = cours.
// fast / run (ms) : temps pour rejoindre l'arrêt d'un bon pas / en courant, pour annoncer les heures limites.
function liveText(c, delay) {
  const dep = c.dep + delay * 1000;
  const leave = dep - c.walk;
  const state = `bus ${c.line} ${delayWords(delay)} (suivi en direct)`;
  if (c.level === 2) {
    return { leave, title: `Presse-toi : pars maintenant · bus ${c.line} à ${hm(dep)}`,
      body: `${state}. D'un bon pas jusqu'à l'arrêt ${c.stop}${c.run ? ` ; en courant, dernier moment à ${hm(dep - c.run)}` : ""}.` };
  }
  if (c.level === 3) {
    return { leave, title: `Cours ! Dernier moment · bus ${c.line} à ${hm(dep)}`,
      body: `${state}. Il faut courir jusqu'à l'arrêt ${c.stop}.` };
  }
  const levels = c.fast && c.run ? `\nTranquille avant ${hm(leave)} · bon pas ${hm(dep - c.fast)} · en courant ${hm(dep - c.run)}` : "";
  return {
    title: c.kind === "go" ? `Pars avant ${hm(leave)} · ${c.ev} à ${c.evStart}` : `Pars avant ${hm(leave)} pour rentrer`,
    body: `${state} : passe à ${hm(dep)} à l'arrêt ${c.stop}${levels}`,
    leave,
  };
}

// Correspondance : l'heure d'arrivée du bus précédent (avec son retard) laisse-t-elle le temps de prendre le suivant ?
// prevDelay : retard déjà connu du bus précédent (alerte de départ), sinon on le cherche sur la fin de son parcours.
function transferStatus(x, vehicles, now, prevDelay) {
  const d1 = prevDelay !== undefined ? prevDelay : trackDelay(x.prev, vehicles, now);
  const d2 = trackDelay(x.next, vehicles, now);
  const arrive = x.arr + (d1 || 0) * 1000;
  const depart = x.dep + (d2 || 0) * 1000;
  const margin = depart - arrive - x.gap;
  return { d1, d2, arrive, depart, margin, ok: margin >= 30000 };
}

// Texte de l'alerte envoyée juste avant d'arriver à l'arrêt de correspondance
function transferText(x, s) {
  if (s.ok) {
    const live = s.d2 === null ? "horaire théorique" : `${delayWords(s.d2)}, suivi en direct`;
    return {
      title: `Changement à ${x.from} : bus ${x.line} à ${hm(s.depart)}${x.stop !== x.from ? ` (arrêt ${x.stop})` : ""}`,
      body: `Bus ${x.line} : ${live} · ton bus arrive vers ${hm(s.arrive)}, ${Math.round(s.margin / 60000)} min pour changer`,
    };
  }
  return {
    title: `Correspondance ratée ? Bus ${x.line} à ${hm(s.depart)}`,
    body: `Ton bus arrive vers ${hm(s.arrive)} à ${x.from}`
      + (x.alt ? ` · bus ${x.line} suivant à ${hm(x.alt)}` : "") + " · ouvre l'appli pour un autre itinéraire",
  };
}

// ---------- Tâche planifiée : envoie les alertes arrivées à l'heure ----------

async function sendDue(env, onlySub = null) {
  const now = Date.now();
  const due = await env.DB.prepare(
    `SELECT a.rowid AS rid, a.sub_id, a.at, a.body, a.check_json, a.postponed, s.endpoint FROM alerts a JOIN subs s ON s.id = a.sub_id
     WHERE a.sent = 0 AND a.at <= ? AND a.at > ?${onlySub ? " AND a.sub_id = ?" : ""}`,
  ).bind(...[now, now - LATE, onlySub].filter((x) => x !== null)).all();
  // Retard en direct : on ne télécharge les positions des bus que s'il y a une alerte à vérifier
  let vehicles = null;
  const ready = [];
  for (const row of due.results) {
    let check = null;
    try { check = row.check_json ? JSON.parse(row.check_json) : null; } catch { /* ignoré */ }
    if (!check) { ready.push(row); continue; }
    if (!vehicles) { try { vehicles = await fetchVehicles(); } catch { vehicles = []; } }
    // Alerte de correspondance (pendant le trajet)
    if (check.kind === "transfer") {
      const x = check.xfer;
      const s = transferStatus(x, vehicles, now);
      console.log(`correspondance ${x.line} : retards ${s.d1} / ${s.d2} s, battement ${Math.round(s.margin / 1000)} s`);
      const newAt = Math.floor((x.arr + (s.d1 || 0) * 1000 - TRANSFER_NOTICE) / 60000) * 60000;
      if (s.d1 >= 120 && newAt > now + 60000 && newAt - (x.arr - TRANSFER_NOTICE) <= POSTPONE_MAX && row.postponed < 5) {
        await env.DB.prepare("UPDATE alerts SET at = ?, postponed = postponed + 1 WHERE rowid = ?").bind(newAt, row.rid).run();
        continue;
      }
      const text = transferText(x, s);
      await env.DB.prepare("UPDATE alerts SET title = ?, body = ? WHERE rowid = ?").bind(text.title, text.body, row.rid).run();
      ready.push(row);
      continue;
    }
    const delay = trackDelay(check, vehicles, now);
    console.log(`ligne ${check.route} : retard ${delay === null ? "inconnu" : Math.round(delay) + " s"}`);
    if (delay === null) { // bus pas encore visible : horaire théorique
      await env.DB.prepare("UPDATE alerts SET body = ? WHERE rowid = ?").bind(`${row.body} · horaire théorique`, row.rid).run();
      ready.push(row);
      continue;
    }
    const live = liveText(check, delay);
    // Trajet avec correspondance : le 1er changement est-il encore possible avec ce retard ?
    if (check.xfer) {
      const s = transferStatus(check.xfer, vehicles, now, delay);
      if (!s.ok) live.body += ` · ⚠ correspondance à ${check.xfer.from} compromise (bus ${check.xfer.line} à ${hm(s.depart)})`;
    }
    const newAt = Math.floor((live.leave - check.before) / 60000) * 60000;
    const original = check.dep - check.walk - check.before;
    // Bus en retard : on repousse l'alerte (et on revérifiera), dans la limite de 25 min
    if (delay >= 120 && newAt > now + 60000 && newAt - original <= POSTPONE_MAX && row.postponed < 5) {
      await env.DB.prepare("UPDATE alerts SET at = ?, postponed = postponed + 1 WHERE rowid = ?").bind(newAt, row.rid).run();
      console.log(`alerte repoussée : retard ${Math.round(delay)} s`);
      continue;
    }
    await env.DB.prepare("UPDATE alerts SET title = ?, body = ? WHERE rowid = ?").bind(live.title, live.body, row.rid).run();
    ready.push(row);
  }
  const bySub = new Map();
  for (const row of ready) {
    if (!bySub.has(row.sub_id)) bySub.set(row.sub_id, { endpoint: row.endpoint, rows: [] });
    bySub.get(row.sub_id).rows.push(row.rid);
  }
  for (const [subId, { endpoint, rows }] of bySub) {
    // Marquée « envoyée » avant le push : le téléphone la trouvera dans /pending en se réveillant
    await env.DB.prepare(`UPDATE alerts SET sent = 1 WHERE rowid IN (${rows.map(() => "?").join(",")})`).bind(...rows).run();
    let status = 0;
    try { status = await sendPush(env, endpoint); } catch (err) { console.log(`push erreur ${err}`); }
    console.log(`push ${new URL(endpoint).hostname} → ${status}`); // visible avec « npx wrangler tail »
    if (status === 404 || status === 410) { // abonnement expiré ou supprimé par le téléphone
      await env.DB.batch([
        env.DB.prepare("DELETE FROM alerts WHERE sub_id = ?").bind(subId),
        env.DB.prepare("DELETE FROM subs WHERE id = ?").bind(subId),
      ]);
    }
  }
  if (!onlySub && new Date(now).getUTCMinutes() === 0) { // ménage une fois par heure
    await env.DB.batch([
      env.DB.prepare("DELETE FROM alerts WHERE at < ?").bind(now - 86400000),
      env.DB.prepare("DELETE FROM alerts WHERE sub_id IN (SELECT id FROM subs WHERE updated < ?)").bind(now - 30 * 86400000),
      env.DB.prepare("DELETE FROM subs WHERE updated < ?").bind(now - 30 * 86400000),
      env.DB.prepare("DELETE FROM hits WHERE at < ?").bind(now - 3600000),
      // Messages « Signaler un problème » déjà lus : effacés au bout de 6 mois (annoncé dans l'aide « Mes données »)
      env.DB.prepare("DELETE FROM feedback WHERE read = 1 AND at < ?").bind(now - 183 * 86400000),
    ]);
  }
  return ready.length;
}

// ---------- Calendrier .ics par lien d'abonnement ----------
// Les ENT et agendas n'autorisent pas un autre site à lire le calendrier (CORS) : on le télécharge ici
// et on le renvoie tel quel. Rien n'est gardé. Seul un vrai calendrier (BEGIN:VCALENDAR) est renvoyé,
// pour que ce relais ne serve pas à lire n'importe quelle page.
const ICS_MAX = 3 * 1024 * 1024;

async function proxyIcs(body) {
  let url;
  try { url = new URL(String(body.url || "").trim().replace(/^webcals?:\/\//i, "https://")); } catch { return [{ error: "bad-url" }, 400]; }
  if (url.protocol !== "https:" || url.username || url.password) return [{ error: "bad-url" }, 400];
  let response;
  try {
    response = await fetch(url.href, { headers: { "User-Agent": "PilePoil-calendrier/1.0", Accept: "text/calendar, */*" }, redirect: "follow" });
  } catch { return [{ error: "unreachable" }, 502]; }
  if (!response.ok) return [{ error: `http-${response.status}` }, 502];
  if (!response.body) return [{ error: "not-ics" }, 422];
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ICS_MAX) { await reader.cancel(); return [{ error: "too-big" }, 413]; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
  const text = new TextDecoder().decode(bytes);
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) return [{ error: "not-ics" }, 422];
  return [{ text }, 200];
}

// ---------- « Signaler un problème » ----------
// Messages gardés dans la base (privés : jamais publiés). Pour les lire :
//   npx wrangler d1 execute pile-poil-alertes --remote --command "SELECT * FROM feedback WHERE read = 0"
// GET /feedback-count (nombre non lus, sans contenu) sert à la tâche GitHub quotidienne qui prévient par un ticket.
async function saveFeedback(request, env, body) {
  const message = String(body.message || "").trim().slice(0, 2000);
  if (message.length < 5) return [{ error: "too-short" }, 400];
  const unread = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE read = 0").first();
  if (unread.n >= FEEDBACK_MAX_UNREAD) return [{ error: "too-many" }, 429];
  if (await rateLimited(request, env, "feedback")) return [{ error: "too-many" }, 429];
  // Empreinte salée de l'IP gardée avec le message : permet de repérer (et d'effacer) un éventuel abus
  const ip = await sha256(`${request.headers.get("CF-Connecting-IP") || "?"}|${env.VAPID_PRIVATE}`);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO feedback (at, message, contact, info, ip_hash, read) VALUES (?, ?, ?, ?, ?, 0)")
    .bind(now, message, String(body.contact || "").trim().slice(0, 100), String(body.info || "").slice(0, 500), ip).run();
  await notifyOwner(env, message, now).catch((err) => console.log(`notif propriétaire : ${err}`));
  return [{ ok: true }, 200];
}

// Prévient le téléphone du propriétaire (celui qui a saisi OWNER_CODE) : une alerte « retour » envoyée tout de suite.
// Le texte part par le même chemin que les alertes de départ (push vide, puis le téléphone vient le chercher).
async function notifyOwner(env, message, now) {
  const owner = await env.DB.prepare("SELECT sub_id FROM owner LIMIT 1").first();
  if (!owner) return;
  await env.DB.prepare("INSERT INTO alerts (sub_id, at, title, body, tag, sent) VALUES (?, ?, ?, ?, ?, 0)")
    .bind(owner.sub_id, now, "Nouveau retour dans l'appli", clean(message).slice(0, 140), `feedback-${now}`).run();
  await sendDue(env, owner.sub_id);
}

// Accès « propriétaire » aux retours (tâche cloud) : jeton secret dans l'en-tête Authorization, comparé par empreinte
async function adminAllowed(request, env) {
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  return Boolean(env.FEEDBACK_TOKEN && given && (await sha256(given)) === (await sha256(env.FEEDBACK_TOKEN)));
}

// GET : retours non lus (sans l'empreinte d'IP) ; POST {ids:[…]} : les marque comme lus
async function adminFeedback(request, env) {
  if (await rateLimited(request, env, "admin")) return [{ error: "too-many" }, 429];
  if (!(await adminAllowed(request, env))) return [{ error: "forbidden" }, 403];
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT rowid AS id, at, message, contact, info FROM feedback WHERE read = 0 ORDER BY at LIMIT 50").all();
    return [{ feedback: rows.results }, 200];
  }
  const body = await readJson(request);
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter(Number.isInteger).slice(0, 50);
  if (ids.length) await env.DB.prepare(`UPDATE feedback SET read = 1 WHERE rowid IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();
  return [{ ok: true, marked: ids.length }, 200];
}

// Type d'un bus (numéro + type), envoyé anonymement depuis la fiche d'un bus. Une seule réponse par appareil
// (empreinte salée de l'IP, jamais lisible) et par bus : un nouvel envoi remplace le précédent.
const FLEET_TYPES = ["hydrogene", "double", "simple", "simple_recent", "simple_ancien", "jaune"];
async function saveFleet(request, env, body) {
  const num = String(body.num || "");
  if (!/^\d{1,4}$/.test(num) || !FLEET_TYPES.includes(body.type)) return [{ error: "bad-request" }, 400];
  if (await rateLimited(request, env, "fleet")) return [{ error: "too-many" }, 429];
  const ip = await sha256(`${request.headers.get("CF-Connecting-IP") || "?"}|fleet|${env.VAPID_PRIVATE}`);
  await env.DB.prepare("INSERT INTO fleet_reports (num, type, ip_hash, at) VALUES (?, ?, ?, ?) ON CONFLICT (num, ip_hash) DO UPDATE SET type = excluded.type, at = excluded.at")
    .bind(num, body.type, ip, Date.now()).run();
  return [{ ok: true }, 200];
}

// ---------- API ----------

async function handle(request, env, path) {
  let body;
  try { body = await readJson(request); } catch (err) { return [{ error: err.message }, err.message === "too-big" ? 413 : 400]; }
  if (path === "/ics") { // pas d'abonnement nécessaire
    if (await rateLimited(request, env, "ics")) return [{ error: "too-many" }, 429];
    return proxyIcs(body);
  }
  if (path === "/feedback") return saveFeedback(request, env, body);
  if (path === "/fleet") return saveFleet(request, env, body);
  let sub;
  try { sub = await authenticate(env, body); } catch (err) { return [{ error: err.message }, err.message === "forbidden" ? 403 : 400]; }
  const now = Date.now();

  // L'appli envoie la liste complète de ses prochaines alertes (elle remplace l'ancienne)
  if (path === "/sync") {
    if (await rateLimited(request, env, "sync")) return [{ error: "too-many" }, 429];
    let endpoint;
    try { endpoint = new URL(body.endpoint); } catch { return [{ error: "bad-endpoint" }, 400]; }
    if (endpoint.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(endpoint.hostname))) return [{ error: "bad-endpoint" }, 400];
    const alerts = (Array.isArray(body.alerts) ? body.alerts : [])
      .filter((a) => Number.isFinite(a.at) && a.at > now - 60000 && a.at < now + HORIZON)
      .slice(0, MAX_ALERTS);
    // Parcours du bus pour vérifier le retard (facultatif) : contrôlé et limité en taille
    const str = (x, n) => String(x || "").slice(0, n);
    const path = (c, max) => {
      if (!c || typeof c !== "object" || !Array.isArray(c.pts) || c.pts.length < 1 || c.pts.length > max) return null;
      if (!c.pts.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return null;
      return { route: str(c.route, 10), dest: (Array.isArray(c.dest) ? c.dest : []).slice(0, 2).map((x) => str(x, 60)),
        pts: c.pts, first: Boolean(c.first) };
    };
    // Correspondance : fin du parcours du bus précédent et début du suivant jusqu'à l'arrêt de changement
    const xferJson = (x) => {
      if (!x || typeof x !== "object") return null;
      const prev = path(x.prev, 20), next = path(x.next, 20);
      if (!prev || !next || ![x.arr, x.dep, x.gap].every(Number.isFinite)) return null;
      return { prev, next, arr: x.arr, dep: x.dep, gap: x.gap, stop: str(x.stop, 60), from: str(x.from, 60), line: str(x.line, 10),
        alt: Number.isFinite(x.alt) ? x.alt : null };
    };
    const checkJson = (c) => {
      if (!c || typeof c !== "object") return null;
      let clean;
      if (c.kind === "transfer") {
        const xfer = xferJson(c.xfer);
        if (!xfer) return null;
        clean = { kind: "transfer", xfer };
      } else {
        const main = path(c, 40);
        if (!main || ![c.dep, c.walk, c.before].every(Number.isFinite)) return null;
        clean = { ...main, dep: c.dep, walk: c.walk, before: c.before, kind: c.kind === "back" ? "back" : "go",
          ev: str(c.ev, 60), evStart: str(c.evStart, 5), line: str(c.line, 10), stop: str(c.stop, 60), xfer: xferJson(c.xfer),
          level: [1, 2, 3].includes(c.level) ? c.level : 1,
          fast: Number.isFinite(c.fast) && c.fast > 0 ? c.fast : null, run: Number.isFinite(c.run) && c.run > 0 ? c.run : null };
      }
      const text = JSON.stringify(clean);
      return text.length <= 6000 ? text : null;
    };
    // Une alerte déjà envoyée (ou annulée par « Je pars ») ne revient pas à la synchro suivante, même si l'appli
    // la recalcule : on ignore celles dont l'étiquette a déjà servi dans les 12 dernières heures.
    const used = new Set((await env.DB.prepare("SELECT tag FROM alerts WHERE sub_id = ? AND sent > 0 AND at > ?")
      .bind(body.id, now - 12 * 3600000).all()).results.map((r) => r.tag));
    const fresh = alerts.filter((a) => !used.has(clean(a.tag).slice(0, 60)));
    const statements = [
      env.DB.prepare(`INSERT INTO subs (id, token_hash, endpoint, updated) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET endpoint = excluded.endpoint, updated = excluded.updated`)
        .bind(body.id, await sha256(body.token), endpoint.href, now),
      env.DB.prepare("DELETE FROM alerts WHERE sub_id = ? AND sent = 0").bind(body.id),
      ...fresh.map((a) => env.DB.prepare("INSERT INTO alerts (sub_id, at, title, body, tag, sent, check_json) VALUES (?, ?, ?, ?, ?, 0, ?)")
        .bind(body.id, Math.round(a.at), clean(a.title), clean(a.body), clean(a.tag).slice(0, 60), checkJson(a.check))),
    ];
    await env.DB.batch(statements);
    return [{ ok: true, alerts: fresh.length }, 200];
  }

  if (!sub) return [{ error: "unknown" }, 404];

  // Réglage caché « propriétaire » : ce téléphone reçoit une notification à chaque retour (code = secret OWNER_CODE)
  if (path === "/owner") {
    if (await rateLimited(request, env, "owner")) return [{ error: "too-many" }, 429];
    if (body.off === true) { // se désinscrire ne demande pas le code
      await env.DB.prepare("DELETE FROM owner WHERE sub_id = ?").bind(body.id).run();
      return [{ ok: true, owner: false }, 200];
    }
    const given = String(body.code || "");
    if (!env.OWNER_CODE || !given || (await sha256(given)) !== (await sha256(env.OWNER_CODE))) return [{ error: "forbidden" }, 403];
    await env.DB.batch([env.DB.prepare("DELETE FROM owner"), env.DB.prepare("INSERT INTO owner (sub_id) VALUES (?)").bind(body.id)]);
    return [{ ok: true, owner: true }, 200];
  }

  // Le téléphone, réveillé par un push, vient chercher le texte des alertes
  if (path === "/pending") {
    const rows = await env.DB.prepare("SELECT rowid AS rid, title, body, tag, at FROM alerts WHERE sub_id = ? AND sent = 1 AND at > ? ORDER BY at")
      .bind(body.id, now - 2 * 3600000).all();
    if (rows.results.length) {
      await env.DB.prepare(`UPDATE alerts SET sent = 2 WHERE rowid IN (${rows.results.map(() => "?").join(",")})`)
        .bind(...rows.results.map((r) => r.rid)).run();
    }
    return [{ alerts: rows.results.map(({ title, body: text, tag, at }) => ({ title, body: text, tag, at })) }, 200];
  }

  // Bouton « Envoyer une alerte test »
  if (path === "/test") {
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM alerts WHERE sub_id = ? AND tag = 'test' AND at > ?")
      .bind(body.id, now - 3600000).first();
    if (recent.n >= 5 || await rateLimited(request, env, "test")) return [{ error: "too-many" }, 429];
    await env.DB.prepare("INSERT INTO alerts (sub_id, at, title, body, tag, sent) VALUES (?, ?, ?, ?, 'test', 0)")
      .bind(body.id, now, "Pile Poil : les alertes marchent", "Tu seras prévenu ici quand il faudra partir.").run();
    await sendDue(env, body.id);
    return [{ ok: true }, 200];
  }

  // Bouton « Je pars » : les rappels pressants (« -l2 », « -l3 ») des prochaines 90 minutes ne seront pas envoyés.
  // Ils passent à « envoyé » (2) pour ne pas être recréés par une nouvelle synchro.
  if (path === "/ack") {
    await env.DB.prepare("UPDATE alerts SET sent = 2 WHERE sub_id = ? AND sent = 0 AND at < ? AND (tag LIKE '%-l2' OR tag LIKE '%-l3')")
      .bind(body.id, now + 90 * 60000).run();
    return [{ ok: true }, 200];
  }

  if (path === "/unsubscribe") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM alerts WHERE sub_id = ?").bind(body.id),
      env.DB.prepare("DELETE FROM subs WHERE id = ?").bind(body.id),
    ]);
    return [{ ok: true }, 200];
  }
  return [{ error: "not-found" }, 404];
}

export default {
  async fetch(request, env) {
    const headers = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/feedback-count") {
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE read = 0").first();
      return json({ unread: row.n }, 200, headers);
    }
    if (path === "/admin/feedback" && (request.method === "GET" || request.method === "POST")) {
      try { const [data, status] = await adminFeedback(request, env); return json(data, status, headers); }
      catch (err) { console.log(`erreur admin : ${err && err.stack || err}`); return json({ error: "server" }, 500, headers); }
    }
    if (request.method !== "POST") return json({ service: "Pile Poil — alertes", ok: true }, 200, headers);
    try {
      const [data, status] = await handle(request, env, path);
      return json(data, status, headers);
    } catch (err) {
      console.log(`erreur ${path} : ${err && err.stack || err}`); // détail dans les journaux, pas dans la réponse
      return json({ error: "server" }, 500, headers);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendDue(env));
  },
};
