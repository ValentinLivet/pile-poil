-- Base D1 du serveur d'alertes (npx wrangler d1 execute pile-poil-alertes --remote --file schema.sql)
CREATE TABLE IF NOT EXISTS subs (
  id TEXT PRIMARY KEY,          -- identifiant aléatoire créé par le téléphone
  token_hash TEXT NOT NULL,     -- empreinte SHA-256 du jeton secret du téléphone
  endpoint TEXT NOT NULL,       -- adresse de push du navigateur (fcm.googleapis.com/…)
  updated INTEGER NOT NULL      -- dernière synchro (ms) : abonnement oublié après 30 jours
);
CREATE TABLE IF NOT EXISTS alerts (
  sub_id TEXT NOT NULL,
  at INTEGER NOT NULL,          -- heure d'envoi (ms depuis 1970)
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tag TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0, -- 0 = à envoyer, 1 = push envoyé, 2 = lu par le téléphone
  check_json TEXT,              -- parcours du bus conseillé, pour vérifier le retard en direct (facultatif)
  postponed INTEGER NOT NULL DEFAULT 0 -- nombre de fois où l'alerte a été repoussée (bus en retard)
);
-- Base déjà créée avant le 2026-12-13 : ALTER TABLE alerts ADD COLUMN check_json TEXT;
--   ALTER TABLE alerts ADD COLUMN postponed INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS alerts_due ON alerts (sent, at);
CREATE INDEX IF NOT EXISTS alerts_sub ON alerts (sub_id);
-- Messages « Signaler un problème » (privés)
CREATE TABLE IF NOT EXISTS feedback (
  at INTEGER NOT NULL,
  message TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  info TEXT NOT NULL DEFAULT '',   -- version de l'appli, type de téléphone, navigateur
  ip_hash TEXT NOT NULL,           -- empreinte salée de l'IP, seulement pour limiter les abus
  read INTEGER NOT NULL DEFAULT 0
);
-- Téléphone du propriétaire : reçoit une notification à chaque retour (une seule ligne)
CREATE TABLE IF NOT EXISTS owner (
  sub_id TEXT PRIMARY KEY
);
-- Limites anti-abus : empreinte salée de l'IP et heure de chaque requête sensible (effacées après 1 h)
CREATE TABLE IF NOT EXISTS hits (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hits_ip ON hits (ip_hash, at);
-- Types de bus signalés depuis l'appli (anonymes) : une réponse par appareil et par bus
CREATE TABLE IF NOT EXISTS fleet_reports (
  num TEXT NOT NULL,
  type TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (num, ip_hash)
);
