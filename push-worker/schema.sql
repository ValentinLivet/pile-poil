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
