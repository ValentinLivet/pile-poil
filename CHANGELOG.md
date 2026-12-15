# Journal des changements — Pile Poil

Numérotation `MAJEUR.MINEUR.CORRECTIF` :
- **CORRECTIF** (0.9.**1**) : un bug réparé, rien de nouveau ;
- **MINEUR** (0.**10**.0) : une nouveauté, rien de cassé (les numéros peuvent dépasser 9 : 0.10, 0.11… 0.100) ;
- **MAJEUR** (**1**.0.0) : l'appli est considérée comme prête (puis, plus tard, un changement qui oblige à refaire ses réglages).

Le numéro de **build** (`?v=` dans `docs/index.html`) monte à chaque mise en ligne ; il est affiché à côté de la version
dans Réglages. Tant que la version est en 0.x, l'appli est en test.

## 0.17.0 — 2026-12-15 : l'écran suit le doigt

- Le balayage entre onglets suit le doigt : l'écran se déplace avec lui, et au relâchement il continue jusqu'au bout (au-delà du tiers de la largeur ou d'un coup de doigt rapide) ou revient. La transition reprend là où le doigt l'a laissée.
- Geste vertical = on défile comme avant ; pas de balayage sur la carte, dans un champ, une fenêtre ou une zone qui défile sur la largeur.

## 0.16.1 — 2026-12-15 : transitions entre les écrans

- Vraies transitions : l'écran qui arrive glisse par-dessus et celui qui part recule un peu (sens selon l'ordre de la barre du bas ; la carte glisse sur toute la largeur). Valable pour la barre du bas, le balayage, l'aide, la liste des bus, l'emploi du temps. Respecte « réduire les animations ».
- Appuis rapides : la transition en cours est terminée proprement.

## 0.16.0 — 2026-12-15 : glisser entre les écrans

- Un balayage horizontal change d'onglet (Trajet, Carte, Arrêts, Favoris, Réglages), avec un petit glissement. Pas depuis la carte (le doigt la déplace), ni dans un champ, une fenêtre ou une zone qui défile sur la largeur, ni dans les écrans secondaires.
- Un nouvel appui sur l'onglet déjà ouvert referme l'écran et revient à la carte.

## 0.15.0 — 2026-12-15 : liste des bus

- Nouvel écran Réglages › « Les bus » : tous les bus connus (liste commune, tes choix, bus croisés sur la carte), le total par type, ce qui manque, un filtre « à définir », et la possibilité de définir le type d'un appui. Retour demandé via « Signaler un problème ».

## 0.14.0 — 2026-12-15 : prévenu dès qu'un retour arrive

- Mode propriétaire caché : 7 appuis sur « Version de l'appli » (Réglages), on tape le code, et ce téléphone reçoit une notification à chaque « Signaler un problème » (nécessite les alertes activées).
- Serveur d'alertes : accès protégé aux retours (`GET/POST /admin/feedback`, jeton secret) pour la tâche cloud qui les lit et prépare les corrections ; table `owner`.

## 0.13.3 — 2026-12-15 : Standard récent / ancien

- Nouveaux types de bus : « Standard récent » (plus confortable) et « Standard ancien ». Le choix « Standard » seul n'est plus proposé ; les bus déjà enregistrés comme tels gardent leur affichage jusqu'à ce qu'on précise.
- Liste commune : 11 et 29 récents, 13 et 37 anciens.
- Serveur d'alertes : accepte les deux nouveaux types dans les signalements.

## 0.13.2 — 2026-12-15 : tracés complets des lignes

- Corrigé : le tracé d'une ligne s'arrêtait avant certains arrêts (ex. ligne 3 après Oeufs Frais, vers Trévenans et Châtenois). Le script ne gardait que le tracé le plus utilisé par sens ; il garde maintenant aussi les variantes qui desservent au moins 3 arrêts de plus.
- Signalé via « Signaler un problème ».

## 0.13.1 — 2026-12-14 : bandeau de mise à jour plus rapide

- Le bandeau apparaît dès que le téléchargement de la nouvelle version commence (« Mise à jour en cours… »), puis passe à « Nouvelle version disponible » avec le bouton Recharger.
- Les bibliothèques de carte (vendor/) sont reprises du cache au lieu d'être retéléchargées : la mise à jour est plus courte.

## 0.13.0 — 2026-12-14 : marge par horaire et heures calmes

- Chaque horaire peut avoir sa propre marge « Arriver en avance de … min » (vide = réglage général). Elle sert au choix du bus
  et à l'alerte « Aucun bus ne t'amène à l'heure ». Les horaires importés (.ics) gardent le réglage général.
- Heures calmes (Mon emploi du temps › Alertes) : aucune alerte dont l'heure tombe dans la plage (par défaut 22:00 – 07:00, passe minuit).
  Les alertes de la plage sont supprimées, pas décalées.

## 0.12.0 — 2026-12-14 : bandeau de mise à jour

- Quand une nouvelle version est installée pendant que l'appli est ouverte, un bandeau « Nouvelle version disponible » propose de recharger.
- L'appli cherche aussi une nouvelle version à chaque retour sur l'écran.

## 0.11.1 — 2026-12-14

- Types renommés : « Standard » (avant « Simple ») et « Articulé » (avant « Double »). Les choix déjà faits restent valables.
- Type inconnu : « Type : définir » ; un toucher déroule les choix, pour prendre moins de place sur la fiche.

## 0.11.0 — 2026-12-14 : type de bus

- La fiche d'un bus sur la carte indique son type (Hydrogène, Double, Simple, Jaune), repéré à son numéro. Si le type est inconnu,
  4 boutons permettent de le choisir en un geste ; « Corriger » change un type déjà indiqué.
- Liste commune dans docs/data/fleet.json (7 bus au départ) + choix gardés sur le téléphone. Le choix est aussi envoyé au serveur,
  de façon anonyme (numéro + type seulement), pour compléter la liste.
- Pas d'icônes pour l'instant (propositions écartées).

## 0.10.1 — 2026-12-14

- Temps de marche saisis dans deux cases « min » et « s » (plus de format m:ss).
- Les rappels pressants s'arrêtent aussi tout seuls quand l'appli ouverte voit que tu te mets en route vers l'arrêt.
- Le compte à rebours (« dans 11 h 52 ») ne se coupe plus en fin de ligne.
- Le bouton « Passer » du tuto d'accueil répond sur toute sa surface (il était en partie recouvert par les pages du carrousel).
- Correctif : les vibrations, le bouton « Je pars » des notifications et le réglage « Rappels pressants » de la 0.10.0 n'étaient pas tous actifs.

## 0.10.0 — 2026-12-14 : alertes par niveaux (tranquille / bon pas / course)

- Pour chaque lieu d'un trajet : temps pour rejoindre l'arrêt **tranquillement**, **en courant** et **d'un bon pas** (en minutes:secondes,
  par exemple 3:20). Course et bon pas sont facultatifs : sinon calculés (course ≈ 65 % du temps tranquille, bon pas = milieu).
- Écran Trajet : les trois heures limites sont affichées et le niveau du moment change de couleur en direct
  (vert « pars tranquillement », orange « presse-toi », rouge « cours ! »). Un bus n'est plus considéré raté tant qu'on peut l'avoir en courant.
- Alertes : une 1re notification (« pars avant … », avec les trois heures), puis une 2e « Presse-toi » et une 3e « Cours ! »
  avec vibrations plus fortes. Bouton **Je pars** sur la notification pour annuler les suivantes ; réglage « Rappels pressants » pour les couper.
- Serveur : une alerte déjà envoyée (ou annulée par « Je pars ») n'est plus recréée par une nouvelle synchro de l'appli.

## 0.9.0 — 2026-12-14 (build 91) : première version numérotée

Tout ce qui existe depuis le début du développement (10 au 14 décembre 2026).

**Carte et bus**
- Carte des lignes et arrêts Optymo (fond OpenFreeMap vectoriel, thème clair/sombre), bus en temps réel (urbain et
  suburbain) qui glissent le long de leur ligne, vélos et autopartage Optymo, info trafic.
- Onglets Lignes, Arrêts (favoris, à proximité, A à Z), recherche d'arrêts et de lignes, fiche arrêt glissable.

**Horaires et prédictions**
- Horaires théoriques (GTFS) et prédiction « annoncé vs prédit » : heure corrigée du retard réel du bus.
- Mode dégradé sur les horaires théoriques si le temps réel est indisponible ; utilisable hors ligne.

**Trajets et itinéraires**
- Trajets personnalisés (rien de préconfiguré), heure limite pour partir de chez soi, bus du trajet, correspondances.
- Recherche d'itinéraire : bus avec jusqu'à 2 correspondances, vélo, autopartage, marche ; lieux enregistrés.

**Emploi du temps et alertes**
- Emploi du temps (alternances, vacances, date de fin) et import d'un agenda .ics (fichier ou lien d'abonnement
  synchronisé chaque jour), avec guide pas à pas pour Outlook, Gmail/Google, Apple et autres.
- Alertes « pars maintenant » appli fermée (notifications Web Push, serveur Cloudflare), avec retard vérifié en direct,
  alerte avant chaque changement, alerte « aucun bus à l'heure », rappel d'ouvrir l'appli chaque semaine.
- Corrigé juste avant cette version : plus de notification « pour rentrer » recréée le soir pour un cours déjà fini.

**Prise en main et vie privée**
- Tuto de bienvenue et guide .ics en carrousel (glissement du doigt), liste « Bien démarrer », aide, « Signaler un
  problème », sauvegarde et restauration des réglages, installation sur l'écran d'accueil (PWA).
- Rien n'est envoyé hors du téléphone sauf ce qu'exigent les alertes ; aucune donnée personnelle dans le dépôt public.

**Sous le capot**
- Collecteur Cloudflare (positions des bus toutes les 15 s) et script de mesure de précision
  (`scripts/measure_precision.py`) pour améliorer les prédictions.
- Révision complète du 13 décembre : sécurité des serveurs et de la page (CSP, limites anti-abus), accessibilité,
  bibliothèques de carte hébergées avec l'appli.
