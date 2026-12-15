# Appli Optymo 2026 — remplacement de l'app Optymo (Belfort)

## Objectif
Application mobile (PWA installable) de transport en commun pour le réseau Optymo (Belfort),
qui remplace l'app officielle actuellement en panne.
Direction (2026-12-12) : appli GÉNÉRALE et personnalisable, RIEN de préconfiguré pour un nouvel utilisateur
(l'utilisateur aime tout pouvoir personnaliser). Partage prévu plus tard : amis, puis peut-être tout le monde.

## Utilisateur
- Infos personnelles (téléphone, arrêts habituels…) : dans CLAUDE.local.md, fichier local ignoré par Git.
  Le dépôt est PUBLIC : n'y écrire aucune info personnelle (adresse, arrêts de domicile, e-mail, clé…).
- Ne veut PAS coder lui-même : Claude écrit tout le code, l'utilisateur teste sur son téléphone.
- Débutant en JS/HTML/CSS et GitHub, connaît Python/C/C++. Expliquer brièvement les choix techniques, en français.

## Architecture (décidée le 2026-12-10) : SANS SERVEUR
- L'API temps réel Optymo renvoie `access-control-allow-origin: *` : le navigateur peut l'appeler directement,
  donc pas de backend FastAPI. Si Optymo bloque un jour ce CORS : ajouter un petit proxy Cloudflare Worker (gratuit).
- Front : site statique HTML/CSS/JavaScript simple, sans outil de build (pas de Vite, pas de framework),
  dans le dossier `docs/`. Carte Leaflet + MapLibre (fond vectoriel OpenFreeMap), bibliothèques hébergées dans `docs/vendor/`
  (copiées depuis npm, empreintes vérifiées ; version dans le nom du dossier). Changer de version : nouveau dossier
  docs/vendor/<nom>-<version> (npm pack), empreinte SRI dans index.html, liste APP_SHELL de sw.js (+ nom du cache).
  .gitattributes interdit toute conversion des fins de ligne dans docs/vendor (sinon SRI faux = appli bloquée).
- Hébergement : GitHub Pages (gratuit), servi depuis le dossier `docs/` de la branche `main`.
  Dépôt public : https://github.com/ValentinLivet/pile-poil
  Site en ligne : https://valentinlivet.github.io/pile-poil/ (mis à jour ~1 min après chaque `git push`)
  GitHub CLI installé : `C:\Program Files\GitHub CLI\gh.exe` (connecté au compte ValentinLivet)
- Données statiques : `scripts/build_gtfs.py` (Python 3.12, bibliothèque standard uniquement) lit `gtfs.zip`
  et génère des JSON compacts dans `docs/data/`. Relancer ce script à chaque nouveau GTFS.
- Stockage local utilisateur (favoris, maison/travail) : localStorage.
- Code JS découpé par thème dans `docs/js/` (scripts classiques, variables globales partagées, chargés
  dans l'ordre par index.html) : 00-theme (dans le <head>), 01-base (état, carte, utilitaires dont escapeHtml),
  02-lines-stops, 03-stop-sheet, 04-traffic, 05-ui (thème, onglets, position), 06-buses (temps réel,
  calage, mouvement), 07-sharing (vélos/autos), 08-predictions (prédit), 09-trip, 10-main (démarrage).
- Sécurité : CSP dans index.html (liste blanche des domaines ; à compléter si on ajoute une source de données),
  aucun script en ligne ; tout texte venu de l'extérieur passe par escapeHtml avant d'aller dans du HTML ;
  build_gtfs.py nettoie les textes (<>"` remplacés) et valide les couleurs du GTFS (mis à jour sans relecture).
- Collecteur de mesures (depuis le 2026-12-12) : `collector/` = Cloudflare Worker + Durable Object SQLite (offre gratuite),
  déployé avec `npx.cmd wrangler deploy` (npx.cmd : PowerShell bloque npx.ps1). Relève les 2 flux Optymo toutes les 15 s
  (5 min entre 1 h et 4 h 30), ne garde que les bus qui ont bougé, 180 jours. État public :
  https://pile-poil-collecteur.pile-poil-collecteur.workers.dev/status ; /export protégé par le secret EXPORT_TOKEN
  (pas encore créé). Analyse des retards habituels (ligne × tranche horaire × type de jour) prévue après 3-4 semaines.
  Surveillance : .github/workflows/check-collector.yml (chaque jour, scripts/check_collector.py) ouvre un ticket
  « Collecteur en panne » (fermé tout seul quand ça remarche) et, après 28 jours, « Assez de mesures pour l'analyse… ».
- Service worker : précharge aussi les fichiers `?v=N` cités dans index.html et supprime leurs anciennes versions.
- Trajets personnalisés (09-trip.js, localStorage "trips" = [{id, a:{name,stop,walk}, b:{...}}], "activeTrip",
  marge commune dans "tripSettings".margin) : créés dans un éditeur (dialog #trip-editor, recherche d'arrêt).
  Nouveau téléphone = aucun trajet (écran d'accueil « Créer un trajet »). Plusieurs trajets = onglets.
  Sens : position (lieu dont l'arrêt est le plus proche), sinon l'heure ; le bouton ⇄ a le dernier mot. Raccourci d'icône « Mon trajet » = `./?view=trip` (manifeste).

## Commandes
- Générer les données : `py -3.12 scripts/build_gtfs.py`
- Lancer en local : `py -3.12 -m http.server 8000 --directory docs` puis http://localhost:8000
- Sur ce PC, `python` pointe vers le Microsoft Store : toujours utiliser `py -3.12`.

## Sources de données
1. API temps réel Optymo (JSON, non documentée, peut casser) :
   https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_urb.php
   + flux suburbain : même URL avec `src=itrsub/get_markers_sub.php`. Les deux ont CORS `*`.
   -> Renvoie `[]` la nuit (aucun bus). Réponse lente (plusieurs secondes).
   Format vérifié le 2026-12-10 : objet `{ "<pupitre>": {ligne, course, pupitre, horodate, lat, lng, ...} }`
   - urbain : `course` = destination (ex. "Gare TGV"), `icone` = n° de ligne ou "T"
     ("T" : sens exact inconnu, observé sur des bus à l'arrêt au terminus)
   - suburbain : `course` = code de course (ex. "23026"), `trajet` = "Origine/Destination"
   - `ligne` = route_id du GTFS (ex. "3", "55" pour la ligne X) ; `horodate` = "JJ/MM/AAAA HH:MM" (à la minute)
   - lat/lng en texte, 4 décimales (~10 m) ; positions mises à jour toutes les ~20 s
   - Aucun identifiant de voyage GTFS (trip_id) : pour relier un bus à un horaire, il faudra
     le déduire (ligne + destination + position le long du tracé).
2. GTFS statique : dataset "Réseau urbain Optymo" sur transport.data.gouv.fr (urbain + suburbain + scolaire).
   Fichier actuel valide du 2026-09-01 au 2027-07-11 (feed_info.txt). À remplacer avant expiration.
3. GTFS-RT : n'existe pas pour Optymo (vérifié le 2026-12-14 sur l'API de transport.data.gouv.fr : les seuls jeux Optymo sont le GTFS statique, le GBFS vélos et le GBFS autopartage ; data.optymo.fr n'expose rien d'autre). Le seul GTFS-RT de la région est celui de Solea (Mulhouse). Reprendre ce point si Optymo publie un jour un flux.
4. Vélos en libre-service (VLS, opérés par Fifteen) : GBFS 2.2, 32 stations, aucun vélo hors station.
   https://data.optymo.fr/vls/gbfs.json existe mais ses sous-fichiers N'ONT PAS de CORS ->
   on lit la copie identique https://gbfs.partners.fifteen.eu/gbfs/2.2/belfort/en/station_{information,status}.json
   (CORS *, vérifiée identique le 2026-12-10), avec data.optymo.fr en secours.
5. Autopartage (ALS) : GBFS https://data.optymo.fr/als/ (CORS *), 53 stations, ~1 voiture par station,
   `num_bikes_available` = nombre de voitures, `vehicle_types_available` = modèles. Noms = codes ("PAR30") :
   l'appli affiche l'arrêt de bus le plus proche.
   Le service worker ne met JAMAIS en cache les données d'un autre domaine.
6. Info trafic : flux RSS https://www.optymo.fr/infos_trafic/feed/ (avec le / final, sinon redirection ; CORS *).
   Par perturbation : <title>, <link>, description HTML (.feed-description = date sans année, .info-lignes strong =
   lignes "21,22,23"). Détail = paragraphes <p> de .wysiwyg sur la page <link> (lus en texte seul, jamais insérés en HTML).
   Non officiel pour les applis. Pas de flux d'alertes GTFS-RT sur transport.data.gouv.fr (vérifié le 10/12/2026).

Mise à jour des horaires : tâche GitHub .github/workflows/update-gtfs.yml (lundi 5 h 17 UTC + lancement manuel)
-> scripts/update_gtfs.py (télécharge l'adresse permanente du GTFS, compare feed_version à docs/data/meta.json,
relance build_gtfs.py si différent) -> branche horaires-<version> + PR (ou ticket avec lien si GitHub refuse la PR).
Rien n'est publié avant fusion. L'appli avertit 21 jours avant la fin de validité (#gtfs-warning, Réglages).
build_gtfs.py est déterministe et ne vide que docs/data/departures et docs/data/trips.

## Fonctionnalités
### Base
- Carte de la ville + position temps réel des bus
- Infos bus (ligne, direction)
- Affichage et filtre/tri des lignes
- Affichage des arrêts
- Position de l'utilisateur (Geolocation API)
- Horaires de passage par arrêt
### Personnalisées (après la base)
- Prochains passages à un ou plusieurs arrêts : horaire annoncé (GTFS) vs prédiction calculée (temps réel)
- "Heure limite pour partir de chez moi" = heure du bus - temps de marche jusqu'à l'arrêt - marge
  (temps de marche et marge : à demander à l'utilisateur)
- Favoris : lignes et arrêts

## Ordre de développement
1. FAIT : GTFS -> JSON + carte (lignes, arrêts, position) + horaires théoriques par arrêt
2. FAIT : bus en temps réel sur la carte (rafraîchi toutes les 10 s, requête coupée après 8 s,
   en pause quand l'appli est cachée). Le serveur Optymo se met à jour toutes les ~10 s.
3. FAIT : mise en ligne sur GitHub Pages + PWA installable (docs/manifest.webmanifest, docs/sw.js,
   icônes générées par scripts/make_icons.py). Hors ligne : carte des lignes, arrêts, horaires et trajet
   marchent ; pas le fond de carte OSM ni le temps réel (jamais mis en cache).
4. FAIT : écran "Mon trajet" (aller/retour), heure limite de départ,
   réglages marche/marge dans localStorage (clé "tripSettings"). S'ouvre au lancement.
5. FAIT : annoncé vs prédit. Chaque bus est relié à un voyage GTFS (data/trips/<ligne>.json) :
   projection sur le parcours (segments entre arrêts), retard = heure observée - heure théorique,
   attribution globale bus <-> voyage. Bus "T" = attend son prochain départ (retard 0).
   Testé le 2026-12-10 vers 14h40 : 37 bus urbains sur 38 reconnus, retards de -1 à +5 min.
   Pas encore vérifié : que l'heure prédite colle à l'heure réelle de passage à l'arrêt.
6. FAIT : favoris (localStorage, clé "favorites" = {stops, lines}) : étoile dans la fiche arrêt et la
   liste des lignes, onglet ★ des lignes, arrêts favoris en tête du panneau et dans "Mon trajet"
   (3 prochains passages, limités aux lignes favorites). Lignes favorites affichées au démarrage.
   Bus qui glissent en 1,5 s entre deux positions (glideMarker).
7. FAIT : vélos et autopartage sur la carte (boutons "Vélos" / "Autopartage", choix mémorisé dans
   localStorage "sharingLayers", rafraîchis toutes les 60 s).
8. RESTE : test terrain de la prédiction ; idée : estimer la position actuelle du bus le long du tracé

## Conventions
- À chaque modification d'un fichier js/ ou de style.css : augmenter le `?v=N` dans docs/index.html (cache du téléphone ;
  même numéro pour tous les fichiers js/)
- Si on change la liste APP_SHELL ou la logique de docs/sw.js : augmenter `CACHE` ("pile-poil-vN")
- Les données JSON sont servies "cache puis réseau" : après un nouveau GTFS, la 2e ouverture montre les nouvelles
- Code : noms de variables en anglais, commentaires en français
- Petits commits Git, un par fonctionnalité
- Ne jamais committer de secrets ; pas de clé API requise
- Avant d'ajouter une dépendance, la justifier en une phrase
- Tester avec des données réelles avant de déclarer une fonctionnalité terminée
- Respecter la licence ODbL des données GTFS (mention de la source dans l'app)

## Risques connus
- L'API temps réel Optymo n'est pas officielle : prévoir un mode dégradé (horaires théoriques GTFS seuls).
- Le GTFS expire (2027-07-11) : relancer build_gtfs.py avec le nouveau fichier.

## Design (refonte en cours, choix validés par l'utilisateur le 2026-12-10)
- Style « B » coloré : bandeau ardoise en haut des écrans, contenu sur cartes blanches arrondies.
- Couleurs : ardoise #2E4A62 (principale) + sable #E8C77A (accent : compte à rebours, onglet actif).
  Mode sombre automatique (prefers-color-scheme) ; tout passe par les variables CSS de style.css.
- Nom : « Pile Poil » (slogan « Le bus, pile à l'heure »). Dans le texte, les deux P en sable (#C99A3A en clair).
- Logo : un P sans barre du bas dont la boucle est une horloge à midi pile (jambage et anneau sable #E8C77A
  sur fond ardoise #2E4A62, aiguilles blanche et sable, repères 12/3/6 h). Géométrie de référence dans
  scripts/make_icons.py, qui génère icon-192/512 (coins arrondis), icon-maskable-512, apple-touch-icon et logo.svg
  (favicon + encart en haut de l'onglet Réglages). Dépôt renommé pile-poil le 2026-12-13 (avant : bus-belfort).
  Ancienne adresse : dépôt public ValentinLivet/bus-belfort (créé le 2026-12-15, pas dans ce dossier) = page de relais « L'appli a déménagé »
  + sw.js qui remplace l'ancien service worker des appli installées (vide les caches, recharge). Non testé sur un vrai téléphone.
- Barre d'onglets en bas : Trajet, Carte, Arrêts, Favoris, Réglages. L'appli s'ouvre sur la carte, centrée sur l'utilisateur.
- Thème : réglage localStorage "theme" = auto | light | dark (light par défaut), appliqué par l'attribut data-theme de <html>
  (petit script dans le <head> pour éviter un flash, puis applyTheme() dans js/05-ui.js qui change aussi le style de carte).
  Dans style.css, le sombre s'écrit [data-theme="dark"] … (jamais @media prefers-color-scheme).
- Onglet Réglages : thème, temps de marche et marge du trajet, bouton Installer, validité du GTFS, sources/licences.
- Icônes : SVG maison dans index.html (<symbol id="i-…">), pas d'émoji. Police du système (aucun téléchargement).
- Pas d'imitation de la charte Optymo ou Naolib (identité propre).
- Fond de carte : vectoriel OpenFreeMap (gratuit, sans clé ni quota) dessiné par MapLibre GL 5.24.1
  (la v6 n'existe qu'en module ES, incompatible avec le pont maplibre-gl-leaflet 0.1.4).
  Styles maison docs/data/map-light.json / map-dark.json générés par scripts/build_map_style.py
  (couleurs façon carte "rues" : bâtiments beige, axes jaunes/orange ; sombre en tons ardoise).
  Le style suit le mode sombre du téléphone. Repli automatique sur les tuiles OSM si MapLibre ne charge pas.
- Crédits : bouton ⓘ en bas à droite, ouvert au démarrage puis replié au 1er geste ou après 5 s
  (conforme aux règles d'attribution OSM).
- Test : l'outil de capture ne voit pas le dessin WebGL ; pour une capture, recréer la couche avec
  canvasContextAttributes: { preserveDrawingBuffer: true } depuis la console.
- Reste : fiche arrêt glissable, finitions des autres écrans selon les retours sur téléphone.
- Bus sur la carte : pastille ronde + flèche de direction. Le bus est posé sur le tracé de sa ligne
  (segment le plus proche à moins de 30 m, snapToRoute) et la flèche prend le cap de la route à cet endroit ;
  le sens (avant/arrière) vient de rawHeading (déplacement réel, sinon course reconnue). Hors tracé : ancien calcul.
  Dès l'ouverture : sens déduit de la destination affichée (pathTowards : tracé dont le terminus est près
  d'un arrêt de ce nom), et horaires détaillés des lignes affichées chargés pour reconnaître les courses.
- Recherche d'itinéraire (js/09b-planner.js, écran #view-plan, bouton « Itinéraire » à côté de la recherche de la carte
  et sur l'écran Trajet) : départ/arrivée = Ma position, arrêts, ou adresses (Base Adresse Nationale
  api-adresse.data.gouv.fr, CORS ok, ajoutée à la CSP). Bus : horaires data/trips (+ retard temps réel si suivi),
  direct ou 1 correspondance (≤ 250 m à pied, 2 à 30 min d'attente) ; + 2 correspondances par une recherche par tours
  type RAPTOR sur tout le réseau (twoTransferJourneys, ~6 ms), gardée seulement si elle fait gagner ≥ 10 min, arrêts à ≤ 900 m, fenêtre 2 h ; par voyage
  on garde la montée qui fait partir le plus tard ; filtre de dominance. Vélo : station la plus proche avec vélo
  / avec place (dispo actuelle), 17 km/h. Voiture : station d'autopartage la plus proche, estimation aller-retour.
  Marche si ≤ 45 min. Affichage immédiat avec estimations à vol d'oiseau, puis affiné avec les vrais chemins
  par les rues (OSRM gratuit FOSSGIS routing.openstreetmap.de, profils routed-foot/bike/car, dans la CSP) :
  durées, coûts et tracés recalculés ; bus tracés le long de la ligne (busShape). Bouton « Ouvrir dans Google Maps »
  (lien maps/dir/?api=1, sans clé). L'API Google Directions est payante (clé + facturation) : non utilisée.
- Itinéraire façon appli de cartes : départ = « Ma position » par défaut (relue à chaque recherche), recherche
  automatique dès que départ + arrivée sont choisis. « Partir maintenant » par défaut (select #plan-when ; « Partir à… » = jour #plan-day sur 7 jours + heure).
  Tri : durée + petit bonus par mode (MODE_BONUS : bus 0, marche 3, vélo 6, voiture 10 min). Cartes de
  résultats entièrement cliquables. Suggestions : ma position (départ seulement), lieux enregistrés, arrêts, lieux
  OpenStreetMap (Photon photon.komoot.io, dans la CSP), adresses BAN. Onglets de mode (Tous / bus / vélo / voiture /
  à pied, mémorisé dans localStorage "planMode") ; vélo = Vélo Optymo + Mon vélo, voiture = Autopartage + Ma voiture.
  Tracé bleu (ROUTE_BLUE), durée + distance par trajet et par tronçon, résumé dans la pastille de la carte.
- Lieux enregistrés : localStorage "places" = [{id, kind: home|work|other, label, name, lat, lon}] (un seul home et
  un seul work), pastilles sous les champs, éditeur #place-editor, Réglages > Mes lieux.
- Info trafic de MES lignes (favorites + lignes des trajets) : bandeau orange sur la carte (#map-alert, masquable,
  clés masquées dans localStorage "dismissedAlerts"), bandeau en tête de Favoris, pastille sur l'onglet Favoris,
  triangle sur les lignes favorites perturbées, étiquette « Tes lignes » dans la liste.
- Vélos / autopartage : bulles enrichies (tarifs SHARING_PRICES avec bascule au 01/01/2027, modèles via
  data.optymo.fr/als/vehicle_types.json) + fenêtre « Comment ça marche ? » (#sharing-info) = résumé des pages
  optymo.fr (relevé le 2026-12-12 ; à revérifier si Optymo change ses tarifs).
- Fiabilité des prévisions mesurée dans le téléphone : SUPPRIMÉE le 2026-12-12 (remplacée par le collecteur
  Cloudflare ; l'ancienne clé localStorage "predictionLog" est effacée au démarrage).
- Fiche arrêt glissable (téléphone, < 700 px) : zone #sheet-drag (poignée + en-tête, collante en haut),
  3 hauteurs small/half/full (30 % / 55 % / plein, setSheetSize), geste rapide = hauteur suivante,
  tout en bas = fermeture, toucher la poignée = moitié <-> plein écran.
- Marqueurs de bus = BusMarker : position au sous-pixel (Leaflet arrondit au pixel entier -> bus qui « tremble »).
- Mouvement continu (motion/motionFrame, réglage "busMotion") : à chaque image (requestAnimationFrame), le bus avance le long du tracé
  à sa vitesse mesurée (4 m/s par défaut), retard des données (POSITION_LAG) compensé, plafonné au prochain
  arrêt de sa course (150 m sinon) et à 60 s d'estimation ; jamais de marche arrière sauf écart > 250 m ;
  rattrapage accéléré (écart/3 par seconde) si le vrai bus est devant. Seulement sur l'onglet Carte, appli visible.

## Finitions (2026-12-13)
- Marge de sécurité séparée supprimée : incluse dans le « temps pour rejoindre l'arrêt » de chaque trajet
  (migration foldMargin, une fois, flag localStorage "marginFolded").
- Écran d'ouverture #splash : les deux aiguilles du logo font un tour, décalées, et finissent en haut ensemble ; CSS pure (~1,6 s, disparaît même sans JS), désactivée si
  prefers-reduced-motion. Animations : apparition des écrans/fiche/fenêtres, appui sur les boutons, onglet actif,
  résultats d'itinéraire en cascade. Couleurs : sable = élément choisi, ardoise = action, bleu = tracé.
- Fiche arrêt : bouton « Y aller » (itinéraire depuis ma position).
- Trajets ⇄ lieux : l'éditeur de trajet affiche les lieux enregistrés (pastilles) ; un appui remplit nom, arrêt
  (paire d'arrêts sur une même ligne si les 2 lieux sont connus, bestStopPair) et temps d'accès (marche OSRM + 2 min).
  Nouveau trajet pré-rempli Maison ⇄ Travail si les deux existent. Code dans 09b-planner.js (prefillTripFromPlaces).
- Bus de l'écran Trajet cliquables (fiche de l'arrêt de départ, filtrée sur la ligne). Interrupteurs (input.switch)
  pour les lignes et le réglage « Bus en mouvement ». Thème : pastille qui glisse (CSS :has).
- Réglages : bouton « Partager l'application » (navigator.share, sinon copie du lien). Tri des lignes : bouton bascule 1-9 / A-Z.
- Écran Arrêts et lignes : onglets Lignes (à gauche, par défaut) / Arrêts (favoris, 5 à proximité si position connue, tous de A à Z par pages de 40)
  ; la recherche filtre l'onglet ouvert (chiffres = numéro de ligne).
- Emploi du temps (js/09c-schedule.js, écran #view-schedule, éditeur #schedule-editor) : horaires = nom, lieu (un bout
  d'un trajet : tripId + side), jours, début/fin, répétition chaque semaine ou 1 sur 2/3/4 (anchor = lundi de référence),
  date de fin facultative, couleur. localStorage "schedule" + "scheduleEarly" (avance à l'arrivée, 5 min).
  Carte sur l'écran Trajet : prochain aller (dernier bus qui arrive à temps) et retour (premier bus après la fin),
  par jour et par lieu (1er horaire / dernier horaire). Pas encore de notification (il faudrait Web Push + serveur).
- Alertes « pars maintenant » (Web Push, appli fermée) : js/09d-alerts.js (réglages dans l'écran Emploi du temps)
  calcule les alertes des 7 jours (aller + retour, X min avant l'heure limite) et les envoie au serveur
  push-worker/ (Cloudflare Worker « pile-poil-alertes » + base D1 + cron chaque minute,
  https://pile-poil-alertes.pile-poil-collecteur.workers.dev). Push SANS contenu : sw.js va lire le texte sur /pending.
  Clé VAPID publique dans wrangler.toml et 09d ; clé privée = secret Cloudflare VAPID_PRIVATE (copie locale
  push-worker/.vapid-private, ignorée par Git). Déployer : cd push-worker ; npx wrangler deploy.
  Logs des envois : npx wrangler tail (dans push-worker). Resynchro à chaque ouverture (au plus toutes les 30 min).

- Import .ics (js/09e-ics.js, dialog #ics-editor) : fichier (lu dans le téléphone) ou lien d'abonnement
  (https/webcal, téléchargé via POST /ics du Worker pile-poil-alertes car les ENT bloquent le CORS ; seul un
  BEGIN:VCALENDAR est renvoyé ; lien remis à jour 1 fois/jour à l'ouverture). Gère RRULE DAILY/WEEKLY (INTERVAL,
  COUNT, UNTIL, BYDAY), EXDATE, RECURRENCE-ID, CANCELLED, heures UTC ; ignore journées entières. Cours datés gardés
  6 mois dans localStorage "icsSources" (lieu = bout d'un trajet, couleur, cours masqués) ; eventsOn() les ajoute.

- Prise en main (js/09f-onboarding.js) : tuto 4 écrans à la 1re ouverture (localStorage "onboarded" ; pas montré
  si des trajets existent), liste « Bien démarrer » en haut de l'écran Trajet (trajet, emploi du temps, alertes,
  installation ; "startHidden"), écran Aide #view-help (Réglages › Aide et tutoriel), installation (beforeinstallprompt
  + explications iPhone/Android). « Signaler un problème » → POST /feedback du Worker (table D1 feedback, privée,
  5/h/IP). La tâche GitHub quotidienne ouvre un ticket « Nouveaux messages dans l'appli » (nombre seulement). Lire :
  cd push-worker ; npx wrangler d1 execute pile-poil-alertes --remote --command "SELECT * FROM feedback WHERE read = 0"
  puis UPDATE feedback SET read = 1 (les messages lus sont effacés automatiquement au bout de 6 mois).
  Notification immédiate (0.14.0) : 7 appuis sur « Version de l'appli » (Réglages) → code propriétaire (secret OWNER_CODE,
  fichier local push-worker/.owner-code, gitignoré) → table owner ; chaque retour crée une alerte « Nouveau retour » envoyée
  tout de suite à ce téléphone. Lecture par la tâche cloud : GET /admin/feedback (en-tête Authorization: Bearer <FEEDBACK_TOKEN>,
  fichier local push-worker/.feedback-token, gitignoré), POST /admin/feedback {ids:[…]} pour marquer lus. Ne jamais afficher ces secrets.

- Liste des bus (0.15.0) : Réglages › « Les bus » (#view-fleet, renderFleet dans 06b-fleet.js). Bus connus = fleet.json + choix locaux (busTypes)
  + numéros croisés en direct (localStorage busSeen, alimenté par noteSeenBuses dans refreshRealtime).

- Navigation (0.16.0) : balayage horizontal entre onglets (setupSwipe dans 05-ui.js, ignoré sur la carte, champs, fenêtres, zones
  défilantes) ; appui sur l'onglet actif = retour à la carte (10-main.js). Suivi du doigt (0.17.0) : setupSwipe (touchstart/move/end, place(t), release) ; commit = showView(next, t) qui reprend l'animation à mi-chemin.
  Transitions (0.16.1) : showView appelle animateViews
  (Web Animations, VIEW_DEPTH donne le sens) ; finishViewTransitions range tout avant chaque navigation.

## Révision complète (2026-12-13)
- Trajets directs vers un terminus (ou arrêt « descente seulement ») : findTrips lit l'arrivée dans data/trips/<ligne>.json
  quand l'arrêt B n'a pas de départ pour ce bus (avant : seulement des correspondances proposées).
- Heures GTFS comptées depuis « midi moins 12 h » (serviceBase dans 01-base.js) : sinon décalage d'1 h les jours
  de changement d'heure. Toujours utiliser serviceBase(jour) + secondes, jamais minuit + secondes.
- Serveur d'alertes : corps lu jusqu'à 256 Ko (avant 32 Ko : un emploi du temps avec correspondances était refusé),
  JSON objet obligatoire, limites par IP et par heure (table D1 hits, empreinte salée, effacée après 1 h :
  sync 300, ics 120, feedback 10, test 20), 500 messages non lus maximum, erreurs sans détail (détail dans les logs).
- Collecteur : jeton /export comparé en temps constant.
- Appli : données externes échappées (badgeHtml + safeColor, noms de ligne, info-bulles d'arrêt, vélos),
  réglages d'alertes vérifiés à la lecture, écran « Impossible de charger » avec Réessayer, version dans Réglages,
  aperçu de lien (Open Graph), noscript, aria-pressed sur les boutons à deux états (setOn), libellés des champs,
  avertissements MapLibre supprimés (style : coalesce sur rank/ref_length ; icônes manquantes = image vide).
- README.md public (présentation, vie privée, architecture, licences).
- Tuto : glisser du doigt (touchstart/touchend, pas de fermeture en glissant sur la dernière page), bouton
  Précédent, « Passer » en haut à droite ; bouton Installer réaffiché si beforeinstallprompt arrive pendant le tuto ;
  iPhone : installer AVANT de créer ses trajets (données Safari non partagées avec l'appli installée).
- Aide « Importer mon agenda avec un lien (.ics) » (#help-ics) : pas à pas Outlook / Google / ENT, envoi du lien au
  téléphone, import dans l'appli ; bouton « Comment trouver le lien ? » dans la fenêtre d'import (ferme la fenêtre, ouvre l'aide).
- Guide en images (v85) : le carrousel du tuto est générique (`tuto.slides`, `tuto.lastLabel`, `tuto.onClose`) ; `ICS_PROVIDERS` (09f : Outlook, Gmail/Google, Apple, autre ; page de choix + chips, étapes numérotées ; textes Outlook calés sur les vrais écrans, « lieux »)
  = 5 pages avec maquettes HTML/CSS (`mock()`, pas de captures : rien de personnel) et liens directs Outlook (perso / Microsoft 365).
  S'ouvre à chaque appui sur « Importer (.ics) » (`openIcsImporter(null, true)` le saute) et via « Guide en images » ; à la fermeture, retour à la fenêtre d'import.

## Reste à faire (noté le 2026-12-13, alertes validées sur le téléphone)
### Limites actuelles des alertes
- Préparées pour 7 jours à chaque ouverture. FAIT : rappel « ouvre l'appli » envoyé à J+6 19 h si l'appli
  n'a pas été rouverte (chaque synchro le repousse).
- FAIT (2026-12-13) : retard en direct. Chaque alerte de départ porte le parcours du bus conseillé (« check » :
  [lat, lon, heure prévue] des 30 arrêts avant la montée). À l'heure de l'alerte, le Worker lit l'API Optymo, cale
  les bus de la ligne sur ce parcours (même calcul que 08-predictions.js) : retard ≥ 2 min → alerte repoussée
  (≤ 25 min, revérifiée), sinon texte « bus 3 en retard de 4 min (suivi en direct) » ; bus invisible → « horaire
  théorique ». Testé sur de vrais bus : écart < 10 s avec l'appli. Colonnes D1 check_json, postponed.
  Limite : un bus pas encore parti de son terminus n'est pas suivi (horaire théorique).
- Une seule alerte par aller et par retour (voulu). FAIT : si aucun bus n'arrive à temps, alerte
  « Aucun bus ne t'amène à l'heure » 1 h avant la limite.
- Emploi du temps relié aux arrêts d'un trajet (correspondances gérées), pas aux lieux enregistrés.
- Vacances : FAIT. Périodes sans cours (localStorage "schedulePauses", 09c-schedule.js : pauseOn, eventsOn vide) ;
  bouton « Pas de cours cette semaine » + période du … au … ; valent aussi pour l'.ics. Périodes finies oubliées.
- Abonnement oublié par le serveur après 30 jours sans synchro.
### Autres
- Sauvegarder / restaurer mes réglages : FAIT (js/09g-backup.js, Réglages › Application ; fichier JSON
  {app:"pile-poil", version:1, data}, clés BACKUP_KEYS ; alertes restaurées désactivées). Plus tard si besoin : synchro sans compte par code/QR,
  données chiffrées dans le téléphone. Pas de vrais comptes (RGPD, friction) tant que l'appli reste entre amis.
- Analyse des données du collecteur vers le 9 janvier 2027 (affiner les prédictions de retard).
- Partage aux amis : FAIT (tuto, aide, signalement).
- Trajets avec correspondance : FAIT (tripBuses/transferTrips dans 09-trip.js, réutilise busJourneys et
  twoTransferJourneys, rayon 400 m : on peut marcher jusqu'à un arrêt voisin, walkFrom/walkTo). Alertes : une alerte
  « Changement à X » 4 min avant chaque correspondance ; le serveur suit alors les deux bus (transferStatus) et
  prévient si la correspondance est ratée (+ bus suivant). L'alerte de départ signale aussi une correspondance
  compromise. Marche/vélo : durées estimées (vol d'oiseau × 1,3) affichées sur l'écran Trajet ; à pied proposé
  (emploi du temps, alertes) si ≤ 45 min et plus tardif que le bus. Limite : pas de nouvel itinéraire calculé par
  le serveur si la correspondance est ratée (il donne seulement le bus suivant de la même ligne).
- GTFS : surveiller l'expiration (la tâche hebdomadaire propose la mise à jour).

## Mesure de précision du temps réel (script prêt, 2026-12-14)
- `scripts/measure_precision.py` (Python, sans dépendance) : télécharge les relevés du collecteur (`--fetch`, jeton dans la variable
  `EXPORT_TOKEN` ou dans `mesures/.token`, dossier `mesures/` ignoré par Git), rattache chaque trajet de bus à un voyage GTFS
  (mêmes critères que 08-predictions.js + programmation dynamique pour ne pas confondre les segments d'un parcours qui repasse
  au même endroit), date le passage réel à chaque arrêt et rejoue 3 prédictions : A horaire théorique, B appli (horaire + retard
  actuel), C horaire + retard habituel (ligne × sens × heure × type de jour, calculé sur les AUTRES jours). Erreurs par ligne,
  heure, type de jour et temps restant avant l'arrivée ; estime aussi le retard réel des positions de l'API (POSITION_LAG = 25 s).
- `py scripts/measure_precision.py --selftest` : bus simulés avec retard connu (retrouvé à ±8 s ; B et C battent A). Pas encore
  testé sur de vraies données (jeton d'export non disponible dans cette session) : à lancer vers le 9 janvier 2027.
- Limite : la « vérité » est elle-même estimée (positions toutes les 20-40 s, horodate à la minute) : ±15 à 20 s.
- FAIT (2026-12-14, v90) : alerte « Pars avant… pour rentrer » reçue à 21 h pour un cours fini à 17 h. Cause : chaque synchro
  recalculait le retour avec « maintenant » comme heure de départ, donc le prochain bus venu, alerte envoyée dans la minute.
  Correctif (computeAlerts, 09d-alerts.js) : pour un cours fini, on ne garde l'alerte que si son heure prévue (calculée comme à
  la fin du cours) n'est pas encore passée.

## Versions (depuis le 2026-12-14)
- Version : `APP_VERSION` dans `docs/js/01-base.js` (MAJEUR.MINEUR.CORRECTIF, départ 0.9.0 ; 1.0.0 = l'utilisateur juge l'appli
  prête, pas avant). Build : numéro `?v=` de `docs/index.html` (monte à chaque mise en ligne). Réglages affiche « 0.9.0 (build 91) »,
  le signalement de problème aussi.
- À chaque version publiée : changer `APP_VERSION`, ajouter une section datée en haut de `CHANGELOG.md` (en français, une ligne
  par changement visible), commit, puis étiquette `git tag vX.Y.Z` + `git push origin vX.Y.Z`. Correctif = bug seul ;
  mineur = nouveauté ; entre deux versions, les petits commits ne changent que le build.

## Alertes par niveaux (v0.10.0, 2026-12-14)
- Lieu = { name, stop, walk (tranquille, marge comprise), run, fast } en minutes décimales (0 = non mesuré) ; saisie « m:ss » (parseDuration /
  formatClock, 09-trip.js). walkLevels(place, extra) : course non mesurée = 65 % (RUN_RATIO), bon pas non mesuré = milieu ; leaveLevel(bus, now) =
  1 tranquille, 2 bon pas, 3 course, 4 raté. Écran Trajet : classes .leave.lv1-3, barre .levels (levelsBar).
- computeAlerts (09d-alerts.js) : N1 à (limite tranquille - avance) puis, si alerts.settings.urgent, N2 « Presse-toi » à la limite tranquille et N3
  « Cours ! » à la limite bon pas ; étiquettes base, base-l2, base-l3 ; check.level 1-3, check.fast / check.run (ms). Serveur : liveText par niveau,
  /ack (« Je pars » : -l2/-l3 des 90 min suivantes passent à sent = 2) et dédoublonnage à /sync (étiquette déjà envoyée dans les 12 h = ignorée).
- sw.js : vibrations selon le niveau, requireInteraction pour -l2/-l3, bouton d'action « Je pars » -> POST /ack.
- Non testé sur téléphone : vibrations, bouton « Je pars », ordre des 3 notifications. À mesurer : temps de course / bon pas de chaque lieu.

## Type de bus (v0.11.0, 2026-12-14)
- L'API ne donne pas le modèle du bus : table numéro -> type dans docs/data/fleet.json (communes) + localStorage busTypes (choix de l'utilisateur), code dans docs/js/06b-fleet.js, ligne « Type » dans busPopup (06-buses.js).
- Envoi anonyme POST /fleet {num, type} -> table D1 fleet_reports (une ligne par appareil et par bus, IP hachée). Pour fusionner dans fleet.json : wrangler d1 execute pile-poil-alertes --remote --command "SELECT num, type, COUNT(*) FROM fleet_reports GROUP BY num, type".
- Pas d'icônes : propositions (silhouettes, pastilles, anneau) refusées par l'utilisateur.

## Marge par horaire et heures calmes (v0.13.0, 2026-12-14)
- early (minutes, null = réglage général) sur chaque horaire manuel ; earlyFor(event) dans 09c-schedule.js, utilisée par busForMove et l'alerte « aucun bus ».
- alertSettings.quiet / quietFrom / quietTo : computeAlerts filtre par inQuietHours(at) (09d-alerts.js). Alertes supprimées, pas décalées ; le serveur n'est pas concerné (retards repoussés non filtrés : cas rare).
