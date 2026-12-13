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
// Secret    : VAPID_PRIVATE (wrangler secret put VAPID_PRIVATE) — jamais dans Git.

const MAX_ALERTS = 60;              // par téléphone
const HORIZON = 8 * 86400000;       // alertes acceptées jusqu'à 8 jours à l'avance
const LATE = 15 * 60000;            // une alerte en retard de plus de 15 min n'est plus envoyée
const TEXT_MAX = 160;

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

// ---------- Tâche planifiée : envoie les alertes arrivées à l'heure ----------

async function sendDue(env, onlySub = null) {
  const now = Date.now();
  const due = await env.DB.prepare(
    `SELECT a.rowid AS rid, a.sub_id, s.endpoint FROM alerts a JOIN subs s ON s.id = a.sub_id
     WHERE a.sent = 0 AND a.at <= ? AND a.at > ?${onlySub ? " AND a.sub_id = ?" : ""}`,
  ).bind(...[now, now - LATE, onlySub].filter((x) => x !== null)).all();
  const bySub = new Map();
  for (const row of due.results) {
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
    ]);
  }
  return due.results.length;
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

// ---------- API ----------

async function handle(request, env, path) {
  let body;
  try { body = await request.json(); } catch { return [{ error: "bad-json" }, 400]; }
  if (path === "/ics") return proxyIcs(body); // pas d'abonnement nécessaire
  let sub;
  try { sub = await authenticate(env, body); } catch (err) { return [{ error: err.message }, err.message === "forbidden" ? 403 : 400]; }
  const now = Date.now();

  // L'appli envoie la liste complète de ses prochaines alertes (elle remplace l'ancienne)
  if (path === "/sync") {
    let endpoint;
    try { endpoint = new URL(body.endpoint); } catch { return [{ error: "bad-endpoint" }, 400]; }
    if (endpoint.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(endpoint.hostname))) return [{ error: "bad-endpoint" }, 400];
    const alerts = (Array.isArray(body.alerts) ? body.alerts : [])
      .filter((a) => Number.isFinite(a.at) && a.at > now - 60000 && a.at < now + HORIZON)
      .slice(0, MAX_ALERTS);
    const statements = [
      env.DB.prepare(`INSERT INTO subs (id, token_hash, endpoint, updated) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET endpoint = excluded.endpoint, updated = excluded.updated`)
        .bind(body.id, await sha256(body.token), endpoint.href, now),
      env.DB.prepare("DELETE FROM alerts WHERE sub_id = ? AND sent = 0").bind(body.id),
      ...alerts.map((a) => env.DB.prepare("INSERT INTO alerts (sub_id, at, title, body, tag, sent) VALUES (?, ?, ?, ?, ?, 0)")
        .bind(body.id, Math.round(a.at), clean(a.title), clean(a.body), clean(a.tag).slice(0, 60))),
    ];
    await env.DB.batch(statements);
    return [{ ok: true, alerts: alerts.length }, 200];
  }

  if (!sub) return [{ error: "unknown" }, 404];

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
    if (recent.n >= 5) return [{ error: "too-many" }, 429];
    await env.DB.prepare("INSERT INTO alerts (sub_id, at, title, body, tag, sent) VALUES (?, ?, ?, ?, 'test', 0)")
      .bind(body.id, now, "Pile Poil : les alertes marchent", "Tu seras prévenu ici quand il faudra partir.").run();
    await sendDue(env, body.id);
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
    if (request.method !== "POST") return json({ service: "Pile Poil — alertes", ok: true }, 200, headers);
    if (Number(request.headers.get("Content-Length") || 0) > 32768) return json({ error: "too-big" }, 413, headers);
    try {
      const [data, status] = await handle(request, env, path);
      return json(data, status, headers);
    } catch (err) {
      return json({ error: "server", detail: String(err && err.message || err).slice(0, 200) }, 500, headers);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendDue(env));
  },
};
